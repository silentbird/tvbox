package com.github.catvod.spider.merge.b0;

/* JADX INFO: compiled from: r8-map-id-965a0e50ca940651838d05ffe705b4d4f364170b53fd767c227eace650f76f7e */
/* JADX INFO: loaded from: /tmp/spider-analysis/wex_classes.dex */
public final class f {
    public static final java.lang.String[] u = {"http://upload.baicanuc.cn/ossfiles/1768320816/api.txt", "http://ossduo.baicanuc.cn/ossfiles/1768320816/api.txt", "https://9280.kstore.vip/api.txt"};
    public static final java.lang.String[] v = {"http://upload.baicanuc.cn/ossfiles/1768320816/item.txt", "http://ossduo.baicanuc.cn/ossfiles/1768320816/item.txt"};
    public static final java.lang.String[] w = {"http://upload.baicanuc.cn/ossfiles/1768320816/aigo.txt", "http://ossduo.baicanuc.cn/ossfiles/1768320816/aigo.txt"};
    public static final java.lang.String[] x = {"http://upload.baicanuc.cn/ossfiles/1768320816/guangya.txt", "http://ossduo.baicanuc.cn/ossfiles/1768320816/guangya.txt"};
    public static volatile com.github.catvod.spider.merge.b0.f y;
    public static volatile java.lang.Exception z;
    public java.lang.String a = "";
    public java.lang.String b = "";
    public com.github.catvod.spider.merge.z0.s c = new com.github.catvod.spider.merge.z0.s();
    public com.github.catvod.spider.merge.z0.s d = new com.github.catvod.spider.merge.z0.s();
    public java.lang.String e;
    public java.lang.String f;
    public java.lang.String g;
    public java.lang.String h;
    public java.lang.String i;
    public java.lang.String j;
    public java.lang.String k;
    public java.lang.String l;
    public java.lang.String m;
    public java.lang.String n;
    public java.lang.String o;
    public java.lang.String p;
    public boolean q;
    public boolean r;
    public java.lang.String s;
    public volatile boolean t;

    public f() {
        new com.github.catvod.spider.merge.b1.p(false);
        this.e = "";
        this.f = "";
        this.g = "";
        this.h = "";
        this.i = "";
        this.j = "";
        this.k = "";
        this.l = "";
        this.m = "";
        this.n = "";
        this.o = "";
        this.p = "";
        this.s = "";
    }

    public static java.lang.String a(java.lang.String str) {
        return str == null ? "" : str.replace("\ufeff", "").trim();
    }

    public static java.lang.String b(java.lang.String str, java.lang.String str2) throws java.lang.Exception {
        java.lang.String strA = a(str);
        if (n(strA)) {
            return strA;
        }
        java.lang.String strA2 = a(com.github.catvod.spider.merge.y0.e.a(strA, "nifanbianyikeyia", "keyijiangjiudian"));
        if (n(strA2)) {
            return strA2;
        }
        java.lang.StringBuilder sbO = com.github.catvod.spider.merge.b2.a.o(str2, " 配置解密失败，返回片段: ");
        java.lang.String strReplace = a(strA).replace('\n', ' ').replace('\r', ' ');
        if (strReplace.length() > 80) {
            strReplace = strReplace.substring(0, 80);
        }
        sbO.append(strReplace);
        throw new java.lang.Exception(sbO.toString());
    }

    public static java.lang.String d(java.lang.String str) throws java.lang.Exception {
        java.lang.String strO = com.github.catvod.spider.merge.h0.d.o(str, null, j());
        if (strO == null || strO.trim().isEmpty()) {
            throw new java.lang.Exception(com.github.catvod.spider.merge.b2.a.w("配置请求为空: ", str));
        }
        return a(strO);
    }

    public static com.github.catvod.spider.merge.b0.f h() {
        if (y == null) {
            synchronized (com.github.catvod.spider.merge.b0.f.class) {
                if (y == null) {
                    com.github.catvod.spider.merge.b0.f fVar = new com.github.catvod.spider.merge.b0.f();
                    try {
                        fVar.p();
                        y = fVar;
                        z = null;
                    } catch (java.lang.Exception e) {
                        z = e;
                        throw e;
                    }
                }
            }
        }
        return y;
    }

    public static java.util.Map j() {
        java.util.HashMap map = new java.util.HashMap();
        map.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
        map.put("Accept", "application/json,text/plain,*/*");
        return java.util.Collections.unmodifiableMap(map);
    }

    public static boolean n(java.lang.String str) {
        if (str == null) {
            return false;
        }
        java.lang.String strTrim = str.trim();
        return strTrim.startsWith("{") || strTrim.startsWith("[") || strTrim.startsWith("http://") || strTrim.startsWith("https://");
    }

    public static com.github.catvod.spider.merge.b0.f o() {
        com.github.catvod.spider.merge.b0.f fVar;
        synchronized (com.github.catvod.spider.merge.b0.f.class) {
            try {
                fVar = y == null ? new com.github.catvod.spider.merge.b0.f() : y;
                try {
                    fVar.p();
                    y = fVar;
                    z = null;
                } catch (java.lang.Exception e) {
                    z = e;
                    throw e;
                }
            } catch (java.lang.Throwable th) {
                throw th;
            }
        }
        return fVar;
    }

    public static com.github.catvod.spider.merge.b0.f q() throws java.lang.Exception {
        long jCurrentTimeMillis = java.lang.System.currentTimeMillis() + 8000;
        while (java.lang.System.currentTimeMillis() < jCurrentTimeMillis) {
            java.lang.Exception exc = z;
            if (exc != null) {
                throw new java.lang.Exception("远程配置初始化失败：" + exc.getMessage());
            }
            com.github.catvod.spider.merge.b0.f fVar = y;
            if (fVar != null && fVar.k()) {
                return fVar;
            }
            java.lang.Thread.sleep(100L);
        }
        com.github.catvod.spider.merge.b0.f fVar2 = y;
        if (fVar2 == null || !fVar2.k()) {
            throw new java.lang.Exception(fVar2 == null ? "远程配置未初始化，请重启应用" : "远程配置初始化中，请稍后重试");
        }
        return fVar2;
    }

    public final void c() {
        java.lang.String str = this.p;
        if (str == null || str.trim().isEmpty()) {
            return;
        }
        try {
            com.github.catvod.spider.merge.f0.d.h(24, "正在下载站点域名配置", false, false);
            com.github.catvod.spider.merge.y0.e.W0(com.github.catvod.spider.merge.y0.e.N0("siteconfig"), d(this.p).getBytes(java.nio.charset.StandardCharsets.UTF_8));
            android.util.Log.i("PanDebug", "RemoteWexConfig config_site saved path=" + com.github.catvod.spider.merge.y0.e.N0("siteconfig").getAbsolutePath() + ", url=" + this.p);
        } catch (java.lang.Throwable th) {
            android.util.Log.i("PanDebug", "RemoteWexConfig config_site failed url=" + this.p + ", error=" + th.getMessage());
        }
    }

    public final java.lang.String e(java.lang.String str, java.lang.String[] strArr) {
        com.github.catvod.spider.merge.y0.i iVarA = com.github.catvod.spider.merge.y0.e.A(java.util.Arrays.asList(strArr), j(), 6000L, new com.github.catvod.spider.merge.a0.a(this, str));
        java.lang.StringBuilder sbP = com.github.catvod.spider.merge.b2.a.p("RemoteWexConfig fastest ", str, " url=");
        sbP.append(iVarA.a);
        sbP.append(", ms=");
        sbP.append(iVarA.c);
        android.util.Log.i("PanDebug", sbP.toString());
        return iVarA.b;
    }

    public final java.lang.String f(java.lang.String[] strArr) {
        com.github.catvod.spider.merge.y0.i iVarA = com.github.catvod.spider.merge.y0.e.A(java.util.Arrays.asList(strArr), j(), 6000L, new com.github.catvod.spider.merge.b0.e(this));
        android.util.Log.i("PanDebug", "RemoteWexConfig fastest guangya.txt url=" + iVarA.a + ", ms=" + iVarA.c);
        return iVarA.b;
    }

    public final java.lang.String g(java.lang.String[] strArr) {
        try {
            return f(strArr);
        } catch (java.lang.Throwable th) {
            android.util.Log.i("PanDebug", "RemoteWexConfig optional guangya.txt skipped: " + th.getMessage());
            return "";
        }
    }

    public final boolean i() {
        java.lang.String str;
        com.github.catvod.spider.merge.z0.s sVar;
        com.github.catvod.spider.merge.z0.s sVar2;
        java.lang.String str2 = this.a;
        return (str2 == null || str2.trim().isEmpty() || (str = this.b) == null || str.trim().isEmpty() || (sVar = this.c) == null || sVar.a.d <= 0 || (sVar2 = this.d) == null || sVar2.a.d <= 0) ? false : true;
    }

    public final boolean k() {
        return this.t && i();
    }

    public final java.lang.String l(java.lang.String str) {
        try {
            com.github.catvod.spider.merge.z0.s sVar = this.c;
            if (sVar == null || !sVar.a.containsKey(str)) {
                return "";
            }
            com.github.catvod.spider.merge.z0.p pVarJ = this.c.j(str);
            pVarJ.getClass();
            return !(pVarJ instanceof com.github.catvod.spider.merge.z0.r) ? this.c.j(str).h() : "";
        } catch (java.lang.Throwable unused) {
            return "";
        }
    }

    /* JADX WARN: Code duplicated, block: B:11:0x0096  */
    public final void m() {
        boolean zA;
        l("stringurl");
        l("stringmd5");
        this.e = l("ucshare");
        l("qkshare");
        this.f = l("xlshare");
        this.g = l("baiduuk");
        this.h = l("uclx");
        this.i = l("qklx");
        this.j = l("baidulx");
        this.k = l("xllx");
        this.l = l("gylx");
        this.m = l("ydlx");
        this.n = l("notice");
        this.o = l("vod_sourceName");
        this.p = l("config_site");
        try {
            com.github.catvod.spider.merge.z0.s sVar = this.c;
            if (sVar == null || !sVar.a.containsKey("panonline")) {
                zA = false;
            } else {
                com.github.catvod.spider.merge.z0.p pVarJ = this.c.j("panonline");
                pVarJ.getClass();
                if (pVarJ instanceof com.github.catvod.spider.merge.z0.r) {
                    zA = false;
                } else {
                    zA = this.c.j("panonline").a();
                }
            }
        } catch (java.lang.Throwable unused) {
        }
        this.q = zA;
        l("configimg");
        this.r = com.github.catvod.spider.merge.y0.e.H().getBoolean("isPanZhuanMaOpen", false);
        android.util.Log.i("PanDebug", "RemoteWexConfig item loaded siteUrl=" + this.a + ", mySiteUrl=" + this.b + ", configSite=" + this.p + ", vodSourceName=" + this.o + ", panOnline=" + this.q);
    }

    public final synchronized void p() {
        try {
            this.t = false;
            try {
                com.github.catvod.spider.merge.f0.d.h(10, "正在读取远程配置", false, false);
                java.lang.String strE = e("api.txt", u);
                this.a = strE;
                if (strE.endsWith("/")) {
                    java.lang.String str = this.a;
                    this.a = str.substring(0, str.length() - 1);
                }
                this.b = this.a + "/wexfnwshinidie";
                com.github.catvod.spider.merge.f0.d.h(18, "正在下载网盘配置", false, false);
                this.c = com.github.catvod.spider.merge.y0.e.w0(e("item.txt", v));
                m();
                c();
                com.github.catvod.spider.merge.f0.d.h(28, "正在下载 Go 配置", false, false);
                this.d = com.github.catvod.spider.merge.y0.e.w0(e("newgo.txt", w));
                com.github.catvod.spider.merge.f0.d.h(36, "正在读取扩展配置", false, false);
                try {
                    com.github.catvod.spider.merge.y0.e.w0(b(d(this.a + "/gg.php"), "gg.php"));
                } catch (java.lang.Throwable unused) {
                    new com.github.catvod.spider.merge.b1.p(false);
                }
                com.github.catvod.spider.merge.f0.d.h(42, "正在读取扩展网盘配置", false, false);
                this.s = g(x);
                if (!i()) {
                    throw new java.lang.Exception("远程配置核心字段不完整");
                }
                this.t = true;
            } catch (java.lang.Exception e) {
                this.t = false;
                throw e;
            }
        } catch (java.lang.Throwable th) {
            throw th;
        }
    }
}
