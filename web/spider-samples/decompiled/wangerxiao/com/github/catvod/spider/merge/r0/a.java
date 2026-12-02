package com.github.catvod.spider.merge.r0;

/* JADX INFO: compiled from: r8-map-id-965a0e50ca940651838d05ffe705b4d4f364170b53fd767c227eace650f76f7e */
/* JADX INFO: loaded from: /tmp/spider-analysis/wex_classes.dex */
public abstract class a {
    public static volatile java.lang.String a = "";

    public static com.github.catvod.spider.merge.p0.b a() {
        java.lang.String strI = com.github.catvod.spider.merge.y0.e.I("Wex_panlian_account", "");
        if (android.text.TextUtils.isEmpty(strI)) {
            return new com.github.catvod.spider.merge.p0.b(1, "", "");
        }
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject(strI);
            return new com.github.catvod.spider.merge.p0.b(1, jSONObject.optString("account"), jSONObject.optString("password"));
        } catch (java.lang.Throwable unused) {
            return new com.github.catvod.spider.merge.p0.b(1, "", "");
        }
    }

    public static void b(int i) {
        if (2 > i || i >= 37) {
            java.lang.StringBuilder sbN = com.github.catvod.spider.merge.b2.a.n(i, "radix ", " was not in valid range ");
            sbN.append(new com.github.catvod.spider.merge.u2.c(2, 36, 1));
            throw new java.lang.IllegalArgumentException(sbN.toString());
        }
    }

    public static final void c(java.io.Closeable closeable, java.lang.Throwable th) throws java.io.IOException {
        if (closeable != null) {
            if (th == null) {
                closeable.close();
                return;
            }
            try {
                closeable.close();
            } catch (java.lang.Throwable th2) {
                com.github.catvod.spider.merge.p0.c.e(th, th2);
            }
        }
    }

    public static synchronized java.lang.String d() {
        if (!android.text.TextUtils.isEmpty(a)) {
            return a;
        }
        com.github.catvod.spider.merge.p0.b bVarA = a();
        if (!android.text.TextUtils.isEmpty(bVarA.b) && !android.text.TextUtils.isEmpty(bVarA.c)) {
            java.util.HashMap map = new java.util.HashMap();
            map.put("username", bVarA.b);
            map.put("password", bVarA.c);
            map.put("remember", "on");
            java.util.HashMap map2 = new java.util.HashMap();
            map2.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
            a = com.github.catvod.spider.merge.h0.d.e((java.util.Map) com.github.catvod.spider.merge.h0.d.m("https://pinglian.lol/api/login.php", map2, map).c);
            return a;
        }
        return "";
    }

    public static final com.github.catvod.spider.merge.m2.b e(java.lang.Enum[] enumArr) {
        com.github.catvod.spider.merge.s2.d.e(enumArr, "entries");
        return new com.github.catvod.spider.merge.m2.b(enumArr);
    }

    public static final boolean f(char c, char c2, boolean z) {
        if (c == c2) {
            return true;
        }
        if (!z) {
            return false;
        }
        char upperCase = java.lang.Character.toUpperCase(c);
        char upperCase2 = java.lang.Character.toUpperCase(c2);
        return upperCase == upperCase2 || java.lang.Character.toLowerCase(upperCase) == java.lang.Character.toLowerCase(upperCase2);
    }

    public static void g(long j, long[] jArr, int i) {
        long jH = com.github.catvod.spider.merge.p0.c.h(com.github.catvod.spider.merge.p0.c.h(com.github.catvod.spider.merge.p0.c.h(com.github.catvod.spider.merge.p0.c.h(com.github.catvod.spider.merge.p0.c.h(j, 4294901760L, 16), 280375465148160L, 8), 67555025218437360L, 4), 868082074056920076L, 2), 2459565876494606882L, 1);
        jArr[i] = jH & (-6148914691236517206L);
        jArr[i + 1] = (jH << 1) & (-6148914691236517206L);
    }

    public static com.github.catvod.spider.merge.n.a h(java.lang.String str, java.lang.String str2) {
        java.lang.String str3 = (str == null || str.length() == 0) ? "AppV7Dsx" : str;
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        sb.append(str2);
        sb.append(str2.contains("?") ? "&" : "?");
        sb.append("action=config&key=");
        sb.append(java.net.URLEncoder.encode(str3, "UTF-8"));
        org.json.JSONObject jSONObject = new org.json.JSONObject(com.github.catvod.spider.merge.h0.d.o(sb.toString(), null, null));
        if (jSONObject.has("error")) {
            throw new java.lang.IllegalStateException(jSONObject.optString("error"));
        }
        org.json.JSONObject jSONObjectOptJSONObject = jSONObject.optJSONObject("data");
        com.github.catvod.spider.merge.n.a aVar = jSONObjectOptJSONObject != null ? new com.github.catvod.spider.merge.n.a(jSONObjectOptJSONObject.optString("key"), jSONObjectOptJSONObject.optString("name"), jSONObjectOptJSONObject.optString("home_url"), jSONObjectOptJSONObject.optString("host"), jSONObjectOptJSONObject.optString("version"), jSONObjectOptJSONObject.optString("version_number"), jSONObjectOptJSONObject.optString("pk_id"), jSONObjectOptJSONObject.optString("build_time"), jSONObjectOptJSONObject.optString("sign_md5"), jSONObjectOptJSONObject.optString("apk_length"), jSONObjectOptJSONObject.optString("parse_key"), jSONObjectOptJSONObject.optString("platform"), jSONObjectOptJSONObject.optString("platform_version"), jSONObjectOptJSONObject.optString("user_agent")) : null;
        if (aVar == null || aVar.b.length() == 0) {
            throw new java.lang.IllegalStateException("AppV7 config empty: ".concat(str3));
        }
        return aVar;
    }

    public static com.github.catvod.spider.merge.z0.p i(com.github.catvod.spider.merge.h1.a aVar) {
        int i = aVar.o;
        if (i == 2) {
            aVar.o = 1;
        }
        try {
            try {
                com.github.catvod.spider.merge.z0.p pVarI = com.github.catvod.spider.merge.b1.i.i(aVar);
                aVar.A(i);
                return pVarI;
            } catch (java.lang.Throwable th) {
                aVar.A(i);
                throw th;
            }
        } catch (java.lang.OutOfMemoryError | java.lang.StackOverflowError e) {
            throw new com.github.catvod.spider.merge.b.b("Failed parsing JSON source: " + aVar + " to Json", e);
        }
    }

    public static com.github.catvod.spider.merge.z0.p j(java.lang.String str) {
        try {
            try {
                com.github.catvod.spider.merge.h1.a aVar = new com.github.catvod.spider.merge.h1.a(new java.io.StringReader(str));
                com.github.catvod.spider.merge.z0.p pVarI = i(aVar);
                try {
                    pVarI.getClass();
                    if (!(pVarI instanceof com.github.catvod.spider.merge.z0.r) && aVar.x() != 10) {
                        throw new com.github.catvod.spider.merge.z0.q("Did not consume the entire document.");
                    }
                    return pVarI;
                } catch (java.lang.NumberFormatException e) {
                    e = e;
                    throw new com.github.catvod.spider.merge.z0.q(e);
                }
            } catch (java.io.IOException e2) {
                throw new com.github.catvod.spider.merge.z0.q(e2);
            }
        } catch (com.github.catvod.spider.merge.h1.c | java.lang.NumberFormatException e3) {
            e = e3;
        }
    }

    public static com.github.catvod.spider.merge.u2.a k(com.github.catvod.spider.merge.u2.c cVar, int i) {
        com.github.catvod.spider.merge.s2.d.e(cVar, "<this>");
        boolean z = i > 0;
        java.lang.Integer numValueOf = java.lang.Integer.valueOf(i);
        if (!z) {
            throw new java.lang.IllegalArgumentException("Step must be positive, was: " + numValueOf + '.');
        }
        int i2 = cVar.a;
        int i3 = cVar.b;
        if (cVar.c <= 0) {
            i = -i;
        }
        return new com.github.catvod.spider.merge.u2.a(i2, i3, i);
    }

    public static final void l(java.lang.Object obj) throws java.lang.Throwable {
        if (obj instanceof com.github.catvod.spider.merge.f2.d) {
            throw ((com.github.catvod.spider.merge.f2.d) obj).a;
        }
    }

    public static java.lang.String m() {
        return "NewWexJava-" + new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.CHINA).format(new java.util.Date()) + ".log";
    }

    public static com.github.catvod.spider.merge.u2.c n(int i, int i2) {
        if (i2 > Integer.MIN_VALUE) {
            return new com.github.catvod.spider.merge.u2.c(i, i2 - 1, 1);
        }
        com.github.catvod.spider.merge.u2.c cVar = com.github.catvod.spider.merge.u2.c.d;
        return com.github.catvod.spider.merge.u2.c.d;
    }

    public static void o(java.lang.String str) {
        try {
            java.io.File fileN0 = com.github.catvod.spider.merge.y0.e.N0("logs");
            if (!fileN0.exists()) {
                fileN0.mkdirs();
            }
            java.io.File file = new java.io.File(fileN0, m());
            if (file.exists() && file.length() > 1048576 && file.delete()) {
                java.io.FileWriter fileWriter = new java.io.FileWriter(file, true);
                try {
                    fileWriter.write(new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", java.util.Locale.CHINA).format(new java.util.Date()));
                    fileWriter.write(" ---- log truncated, max 1MB ----\n");
                    fileWriter.close();
                } catch (java.lang.Throwable th) {
                    try {
                        fileWriter.close();
                    } catch (java.lang.Throwable th2) {
                        th.addSuppressed(th2);
                    }
                    throw th;
                }
            }
            java.io.File[] fileArrListFiles = com.github.catvod.spider.merge.y0.e.N0("logs").listFiles(new com.github.catvod.spider.merge.c0.a(0));
            if (fileArrListFiles != null) {
                if (fileArrListFiles.length > 7) {
                    java.util.Arrays.sort(fileArrListFiles, new com.github.catvod.spider.merge.b1.l(1));
                    for (int i = 7; i < fileArrListFiles.length; i++) {
                        try {
                            fileArrListFiles[i].delete();
                        } catch (java.lang.Throwable unused) {
                        }
                    }
                }
            }
            java.io.FileWriter fileWriter2 = new java.io.FileWriter(file, true);
            try {
                fileWriter2.write(new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", java.util.Locale.CHINA).format(new java.util.Date()));
                fileWriter2.write(32);
                if (str == null) {
                    str = "";
                }
                fileWriter2.write(str);
                fileWriter2.write(10);
                fileWriter2.close();
            } catch (java.lang.Throwable th3) {
                try {
                    fileWriter2.close();
                } catch (java.lang.Throwable th4) {
                    th3.addSuppressed(th4);
                }
                throw th3;
            }
        } catch (java.lang.Throwable unused2) {
        }
    }
}
