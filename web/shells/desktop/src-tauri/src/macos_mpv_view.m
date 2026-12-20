#import <Cocoa/Cocoa.h>
#import <CoreFoundation/CoreFoundation.h>
#import <OpenGL/OpenGL.h>
#import <OpenGL/gl3.h>
#import <QuartzCore/QuartzCore.h>
#import <dispatch/dispatch.h>
#import <pthread.h>
#import <stdatomic.h>
#import <stdbool.h>
#import <stdint.h>
#import <string.h>

// Minimal libmpv v2 render API ABI definitions (loaded dynamically via libloading in Rust;
// zero compile-time dependency on libmpv headers so CI/local builds work seamlessly).
typedef struct cb_mpv_render_param {
    int type;
    void *data;
} cb_mpv_render_param;

typedef struct cb_mpv_opengl_init_params {
    void *(*get_proc_address)(void *ctx, const char *name);
    void *get_proc_address_ctx;
} cb_mpv_opengl_init_params;

typedef struct cb_mpv_opengl_fbo {
    int fbo;
    int w;
    int h;
    int internal_format;
} cb_mpv_opengl_fbo;

enum {
    CB_MPV_RENDER_PARAM_INVALID = 0,
    CB_MPV_RENDER_PARAM_API_TYPE = 1,
    CB_MPV_RENDER_PARAM_OPENGL_INIT_PARAMS = 2,
    CB_MPV_RENDER_PARAM_OPENGL_FBO = 3,
    CB_MPV_RENDER_PARAM_FLIP_Y = 4,
};

typedef int (*cb_fn_render_ctx_create)(void **res, void *mpv, const cb_mpv_render_param *params);
typedef void (*cb_fn_render_ctx_free)(void *ctx);
typedef void (*cb_fn_render_ctx_set_update_cb)(void *ctx, void (*cb)(void *), void *cb_ctx);
typedef int (*cb_fn_render_ctx_render)(void *ctx, const cb_mpv_render_param *params);
typedef uint64_t (*cb_fn_render_ctx_update)(void *ctx);

typedef struct cb_mpv_render_fns {
    cb_fn_render_ctx_create create;
    cb_fn_render_ctx_free free;
    cb_fn_render_ctx_set_update_cb set_update_callback;
    cb_fn_render_ctx_render render;
    cb_fn_render_ctx_update update;
} cb_mpv_render_fns;

static void *cb_gl_get_proc_address(void *ctx, const char *name) {
    (void)ctx;
    if (!name) return NULL;
    static CFBundleRef glBundle = NULL;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        glBundle = CFBundleGetBundleWithIdentifier(CFSTR("com.apple.opengl"));
    });
    if (!glBundle) return NULL;
    CFStringRef symbolName = CFStringCreateWithCString(
        kCFAllocatorDefault,
        name,
        kCFStringEncodingASCII
    );
    if (!symbolName) return NULL;
    void *addr = CFBundleGetFunctionPointerForName(glBundle, symbolName);
    CFRelease(symbolName);
    return addr;
}

@interface CineBoxMpvLayer : CAOpenGLLayer {
    pthread_mutex_t _lock;
    void *_mpvHandle;
    void *_renderCtx;
    cb_mpv_render_fns _fns;
    bool _hasFns;
    CGLContextObj _cglCtx;
    atomic_bool _redrawScheduled;
}
- (void)attachMpvHandle:(void *)mpvHandle fns:(cb_mpv_render_fns)fns;
- (void)detachMpv;
- (void)scheduleRedrawFromMpvThread;
@end

static void cb_mpv_update_callback(void *cb_ctx) {
    if (!cb_ctx) return;
    CineBoxMpvLayer *layer = (__bridge CineBoxMpvLayer *)cb_ctx;
    [layer scheduleRedrawFromMpvThread];
}

@implementation CineBoxMpvLayer

- (instancetype)init {
    self = [super init];
    if (self) {
        pthread_mutex_init(&_lock, NULL);
        _mpvHandle = NULL;
        _renderCtx = NULL;
        _hasFns = false;
        _cglCtx = NULL;
        atomic_init(&_redrawScheduled, false);
        self.asynchronous = NO;
        self.opaque = YES;
        self.needsDisplayOnBoundsChange = YES;
        self.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
    }
    return self;
}

- (void)dealloc {
    [self detachMpv];
    pthread_mutex_destroy(&_lock);
}

- (CGLPixelFormatObj)copyCGLPixelFormatForDisplayMask:(uint32_t)mask {
    (void)mask;
    CGLPixelFormatAttribute attrs[] = {
        kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_3_2_Core,
        kCGLPFAAccelerated,
        kCGLPFADoubleBuffer,
        kCGLPFAAllowOfflineRenderers,
        kCGLPFAColorSize, (CGLPixelFormatAttribute)24,
        kCGLPFAAlphaSize, (CGLPixelFormatAttribute)8,
        (CGLPixelFormatAttribute)0,
    };
    CGLPixelFormatObj pix = NULL;
    GLint npix = 0;
    CGLError err = CGLChoosePixelFormat(attrs, &pix, &npix);
    if (err != kCGLNoError || !pix) {
        // Fallback without double-buffer / offline renderer flags
        CGLPixelFormatAttribute fallback[] = {
            kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_3_2_Core,
            kCGLPFAAccelerated,
            (CGLPixelFormatAttribute)0,
        };
        CGLChoosePixelFormat(fallback, &pix, &npix);
    }
    return pix;
}

- (CGLContextObj)copyCGLContextForPixelFormat:(CGLPixelFormatObj)pixelFormat {
    CGLContextObj ctx = [super copyCGLContextForPixelFormat:pixelFormat];
    if (ctx) {
        GLint swapInterval = 1;
        CGLSetParameter(ctx, kCGLCPSwapInterval, &swapInterval);
        pthread_mutex_lock(&_lock);
        _cglCtx = ctx;
        [self ensureRenderContextLockedWithCgl:ctx];
        pthread_mutex_unlock(&_lock);
    }
    return ctx;
}

- (void)releaseCGLContext:(CGLContextObj)ctx {
    pthread_mutex_lock(&_lock);
    if (_renderCtx && _hasFns && _fns.free) {
        if (_fns.set_update_callback) {
            _fns.set_update_callback(_renderCtx, NULL, NULL);
        }
        CGLLockContext(ctx);
        CGLSetCurrentContext(ctx);
        _fns.free(_renderCtx);
        CGLSetCurrentContext(NULL);
        CGLUnlockContext(ctx);
        _renderCtx = NULL;
    }
    if (_cglCtx == ctx) {
        _cglCtx = NULL;
    }
    pthread_mutex_unlock(&_lock);
    [super releaseCGLContext:ctx];
}

- (void)ensureRenderContextLockedWithCgl:(CGLContextObj)ctx {
    if (_renderCtx || !_mpvHandle || !_hasFns || !_fns.create || !ctx) {
        return;
    }
    CGLLockContext(ctx);
    CGLSetCurrentContext(ctx);

    cb_mpv_opengl_init_params glInit = {
        .get_proc_address = cb_gl_get_proc_address,
        .get_proc_address_ctx = NULL,
    };
    static char apiType[] = "opengl";
    cb_mpv_render_param params[] = {
        { CB_MPV_RENDER_PARAM_API_TYPE, apiType },
        { CB_MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &glInit },
        { CB_MPV_RENDER_PARAM_INVALID, NULL },
    };

    void *created = NULL;
    int rc = _fns.create(&created, _mpvHandle, params);
    if (rc >= 0 && created) {
        _renderCtx = created;
        if (_fns.set_update_callback) {
            _fns.set_update_callback(_renderCtx, cb_mpv_update_callback, (__bridge void *)self);
        }
    }

    CGLSetCurrentContext(NULL);
    CGLUnlockContext(ctx);
}

- (void)attachMpvHandle:(void *)mpvHandle fns:(cb_mpv_render_fns)fns {
    pthread_mutex_lock(&_lock);
    if (_renderCtx && _hasFns && _fns.free && _cglCtx) {
        if (_fns.set_update_callback) {
            _fns.set_update_callback(_renderCtx, NULL, NULL);
        }
        CGLLockContext(_cglCtx);
        CGLSetCurrentContext(_cglCtx);
        _fns.free(_renderCtx);
        CGLSetCurrentContext(NULL);
        CGLUnlockContext(_cglCtx);
        _renderCtx = NULL;
    }
    _mpvHandle = mpvHandle;
    _fns = fns;
    _hasFns = (fns.create != NULL && fns.free != NULL && fns.render != NULL);
    if (_cglCtx) {
        [self ensureRenderContextLockedWithCgl:_cglCtx];
    }
    pthread_mutex_unlock(&_lock);

    dispatch_async(dispatch_get_main_queue(), ^{
        [self setNeedsDisplay];
    });
}

- (void)detachMpv {
    pthread_mutex_lock(&_lock);
    if (_renderCtx && _hasFns && _fns.free) {
        if (_fns.set_update_callback) {
            _fns.set_update_callback(_renderCtx, NULL, NULL);
        }
        if (_cglCtx) {
            CGLLockContext(_cglCtx);
            CGLSetCurrentContext(_cglCtx);
            _fns.free(_renderCtx);
            CGLSetCurrentContext(NULL);
            CGLUnlockContext(_cglCtx);
        } else {
            _fns.free(_renderCtx);
        }
        _renderCtx = NULL;
    }
    _mpvHandle = NULL;
    pthread_mutex_unlock(&_lock);
}

- (void)scheduleRedrawFromMpvThread {
    bool expected = false;
    if (!atomic_compare_exchange_strong(&_redrawScheduled, &expected, true)) {
        return;
    }
    __weak CineBoxMpvLayer *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        CineBoxMpvLayer *strongSelf = weakSelf;
        if (!strongSelf) return;
        atomic_store(&strongSelf->_redrawScheduled, false);
        [strongSelf setNeedsDisplay];
    });
}

- (BOOL)canDrawInCGLContext:(CGLContextObj)ctx
                pixelFormat:(CGLPixelFormatObj)pf
               forLayerTime:(CFTimeInterval)t
                displayTime:(const CVTimeStamp *)ts {
    (void)ctx;
    (void)pf;
    (void)t;
    (void)ts;
    return YES;
}

- (void)drawInCGLContext:(CGLContextObj)ctx
             pixelFormat:(CGLPixelFormatObj)pf
            forLayerTime:(CFTimeInterval)t
             displayTime:(const CVTimeStamp *)ts {
    (void)pf;
    (void)t;
    (void)ts;

    GLint fbo = 0;
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &fbo);
    GLint vp[4] = { 0, 0, 0, 0 };
    glGetIntegerv(GL_VIEWPORT, vp);

    int width = vp[2];
    int height = vp[3];
    if (width <= 0 || height <= 0) {
        CGFloat scale = self.contentsScale > 0.0 ? self.contentsScale : 1.0;
        width = (int)(self.bounds.size.width * scale);
        height = (int)(self.bounds.size.height * scale);
    }

    pthread_mutex_lock(&_lock);
    if (!_renderCtx && _mpvHandle && _hasFns) {
        _cglCtx = ctx;
        // Already inside active CGL context on main thread
        cb_mpv_opengl_init_params glInit = {
            .get_proc_address = cb_gl_get_proc_address,
            .get_proc_address_ctx = NULL,
        };
        static char apiType[] = "opengl";
        cb_mpv_render_param initParams[] = {
            { CB_MPV_RENDER_PARAM_API_TYPE, apiType },
            { CB_MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &glInit },
            { CB_MPV_RENDER_PARAM_INVALID, NULL },
        };
        void *created = NULL;
        if (_fns.create && _fns.create(&created, _mpvHandle, initParams) >= 0 && created) {
            _renderCtx = created;
            if (_fns.set_update_callback) {
                _fns.set_update_callback(_renderCtx, cb_mpv_update_callback, (__bridge void *)self);
            }
        }
    }

    void *renderCtx = _renderCtx;
    cb_fn_render_ctx_render renderFn = _hasFns ? _fns.render : NULL;
    cb_fn_render_ctx_update updateFn = _hasFns ? _fns.update : NULL;
    pthread_mutex_unlock(&_lock);

    if (renderCtx && renderFn && width > 0 && height > 0) {
        if (updateFn) {
            (void)updateFn(renderCtx);
        }
        cb_mpv_opengl_fbo fboParam = {
            .fbo = (int)fbo,
            .w = width,
            .h = height,
            .internal_format = 0,
        };
        int flipY = 1;
        cb_mpv_render_param drawParams[] = {
            { CB_MPV_RENDER_PARAM_OPENGL_FBO, &fboParam },
            { CB_MPV_RENDER_PARAM_FLIP_Y, &flipY },
            { CB_MPV_RENDER_PARAM_INVALID, NULL },
        };
        renderFn(renderCtx, drawParams);
    } else {
        glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
        glClear(GL_COLOR_BUFFER_BIT);
    }

    glFlush();
}

@end

@interface CineBoxMpvView : NSView
@property (nonatomic, readonly) CineBoxMpvLayer *mpvLayer;
@end

@implementation CineBoxMpvView

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (self) {
        self.wantsLayer = YES;
        self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawDuringViewResize;
        self.autoresizingMask = NSViewNotSizable;
        self.hidden = YES;
    }
    return self;
}

- (CALayer *)makeBackingLayer {
    return [[CineBoxMpvLayer alloc] init];
}

- (CineBoxMpvLayer *)mpvLayer {
    return (CineBoxMpvLayer *)self.layer;
}

- (NSView *)hitTest:(NSPoint)point {
    (void)point;
    // Never capture mouse or scroll events; the transparent WKWebView above handles all input.
    return nil;
}

- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    CGFloat scale = self.window ? self.window.backingScaleFactor : 1.0;
    if (scale > 0.0 && self.layer) {
        self.layer.contentsScale = scale;
        [self.layer setNeedsDisplay];
    }
}

@end

static void cb_make_wkwebviews_transparent(NSView *root) {
    if (!root) return;
    Class wkClass = NSClassFromString(@"WKWebView");
    if (wkClass && [root isKindOfClass:wkClass]) {
        @try {
            [root setValue:@NO forKey:@"drawsBackground"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
    }
    for (NSView *sub in root.subviews) {
        cb_make_wkwebviews_transparent(sub);
    }
}

static void cb_run_on_main_sync(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

void *cinebox_macos_mpv_create_view(void *parent_ns_view) {
    if (!parent_ns_view) return NULL;
    __block void *result = NULL;
    cb_run_on_main_sync(^{
        NSView *hostView = (__bridge NSView *)parent_ns_view;
        NSWindow *win = hostView.window;
        NSView *contentView = (win && win.contentView) ? win.contentView : hostView;
        if (!contentView) return;

        if (win) {
            win.opaque = NO;
            win.backgroundColor = [NSColor colorWithRed:11.0 / 255.0
                                                  green:12.0 / 255.0
                                                   blue:16.0 / 255.0
                                                  alpha:1.0];
        }
        cb_make_wkwebviews_transparent(contentView);

        CineBoxMpvView *mpvView = [[CineBoxMpvView alloc] initWithFrame:NSMakeRect(0, 0, 1, 1)];
        CGFloat scale = win ? win.backingScaleFactor : 2.0;
        if (scale > 0.0 && mpvView.layer) {
            mpvView.layer.contentsScale = scale;
        }
        // Insert strictly behind WKWebView inside the same NSWindow contentView so dragging,
        // resizing, Mission Control, and native macOS Fullscreen stay 100% locked together.
        [contentView addSubview:mpvView positioned:NSWindowBelow relativeTo:nil];
        result = (void *)CFBridgingRetain(mpvView);
    });
    return result;
}

void cinebox_macos_mpv_set_bounds(
    void *mpv_view_ptr,
    double x,
    double y,
    double width,
    double height,
    bool visible
) {
    if (!mpv_view_ptr) return;
    cb_run_on_main_sync(^{
        CineBoxMpvView *mpvView = (__bridge CineBoxMpvView *)mpv_view_ptr;
        NSView *parent = mpvView.superview;
        if (!parent || !visible || width <= 0.0 || height <= 0.0) {
            mpvView.hidden = YES;
            return;
        }

        // Ensure WKWebView stays non-opaque after cross-origin navigations
        cb_make_wkwebviews_transparent(parent);

        NSRect bounds = parent.bounds;
        double cw = bounds.size.width;
        double ch = bounds.size.height;
        if (cw <= 0.0 || ch <= 0.0) {
            mpvView.hidden = YES;
            return;
        }

        // 2pt safety bleed inside parent bounds to eliminate Retina sub-pixel slits around CSS cutout
        const double bleed = 2.0;
        double left = x - bleed;
        double top = y - bleed;
        double right = x + width + bleed;
        double bottom = y + height + bleed;

        if (right <= 0.0 || bottom <= 0.0 || left >= cw || top >= ch) {
            mpvView.hidden = YES;
            return;
        }

        if (left < 0.0) left = 0.0;
        if (top < 0.0) top = 0.0;
        if (right > cw) right = cw;
        if (bottom > ch) bottom = ch;

        double clampedW = right - left;
        double clampedH = bottom - top;
        if (clampedW <= 0.0 || clampedH <= 0.0) {
            mpvView.hidden = YES;
            return;
        }

        double frameY = [parent isFlipped] ? top : (ch - top - clampedH);
        NSRect nextFrame = NSMakeRect(left, frameY, clampedW, clampedH);

        if (!NSEqualRects(mpvView.frame, nextFrame)) {
            mpvView.frame = nextFrame;
        }
        CGFloat scale = mpvView.window ? mpvView.window.backingScaleFactor : 2.0;
        if (scale > 0.0 && mpvView.layer && mpvView.layer.contentsScale != scale) {
            mpvView.layer.contentsScale = scale;
        }
        if (mpvView.hidden) {
            mpvView.hidden = NO;
        }
        [mpvView.layer setNeedsDisplay];
    });
}

void cinebox_macos_mpv_hide(void *mpv_view_ptr) {
    if (!mpv_view_ptr) return;
    cb_run_on_main_sync(^{
        CineBoxMpvView *mpvView = (__bridge CineBoxMpvView *)mpv_view_ptr;
        mpvView.hidden = YES;
    });
}

void cinebox_macos_mpv_set_edr(void *mpv_view_ptr, bool enabled) {
    if (!mpv_view_ptr) return;
    cb_run_on_main_sync(^{
        CineBoxMpvView *mpvView = (__bridge CineBoxMpvView *)mpv_view_ptr;
        CALayer *layer = mpvView.layer;
        if ([layer respondsToSelector:@selector(setWantsExtendedDynamicRangeContent:)]) {
            layer.wantsExtendedDynamicRangeContent = enabled ? YES : NO;
        }
    });
}

void cinebox_macos_mpv_attach(void *mpv_view_ptr, void *mpv_handle, cb_mpv_render_fns fns) {
    if (!mpv_view_ptr || !mpv_handle) return;
    cb_run_on_main_sync(^{
        CineBoxMpvView *mpvView = (__bridge CineBoxMpvView *)mpv_view_ptr;
        [mpvView.mpvLayer attachMpvHandle:mpv_handle fns:fns];
    });
}

void cinebox_macos_mpv_detach(void *mpv_view_ptr) {
    if (!mpv_view_ptr) return;
    cb_run_on_main_sync(^{
        CineBoxMpvView *mpvView = (__bridge CineBoxMpvView *)mpv_view_ptr;
        [mpvView.mpvLayer detachMpv];
    });
}

void cinebox_macos_mpv_destroy_view(void *mpv_view_ptr) {
    if (!mpv_view_ptr) return;
    cb_run_on_main_sync(^{
        CineBoxMpvView *mpvView = (CineBoxMpvView *)CFBridgingRelease(mpv_view_ptr);
        [mpvView.mpvLayer detachMpv];
        [mpvView removeFromSuperview];
    });
}
