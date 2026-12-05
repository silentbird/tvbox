# Keep Android WebView JavascriptInterface methods
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.cinebox.shell.MainActivity$CineBoxJsBridge { *; }
