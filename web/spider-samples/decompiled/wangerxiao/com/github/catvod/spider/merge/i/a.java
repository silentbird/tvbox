package com.github.catvod.spider.merge.i;

/* JADX INFO: compiled from: r8-map-id-965a0e50ca940651838d05ffe705b4d4f364170b53fd767c227eace650f76f7e */
/* JADX INFO: loaded from: /tmp/spider-analysis/wex_classes.dex */
public final class a {
    public static final okhttp3.MediaType c = okhttp3.MediaType.get("text/plain");
    public com.github.catvod.spider.merge.n.a a;
    public java.lang.String b;

    public static org.json.JSONObject c() throws org.json.JSONException {
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("token", "");
        return jSONObject;
    }

    public static java.lang.String d(byte[] bArr) throws java.io.IOException {
        if (bArr == null || bArr.length == 0) {
            return "";
        }
        if (bArr.length >= 2 && (bArr[0] & 255) == 31 && (bArr[1] & 255) == 139) {
            java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
            java.util.zip.GZIPInputStream gZIPInputStream = new java.util.zip.GZIPInputStream(new java.io.ByteArrayInputStream(bArr));
            try {
                byte[] bArr2 = new byte[4096];
                while (true) {
                    int i = gZIPInputStream.read(bArr2);
                    if (i == -1) {
                        break;
                    }
                    byteArrayOutputStream.write(bArr2, 0, i);
                }
                gZIPInputStream.close();
                bArr = byteArrayOutputStream.toByteArray();
            } catch (java.lang.Throwable th) {
                try {
                    gZIPInputStream.close();
                } catch (java.lang.Throwable th2) {
                    th.addSuppressed(th2);
                }
                throw th;
            }
        }
        return new java.lang.String(bArr, java.nio.charset.StandardCharsets.UTF_8);
    }

    public static java.lang.String e(java.lang.String str, java.util.LinkedHashMap linkedHashMap) {
        okhttp3.OkHttpClient okHttpClientBuild = com.github.catvod.spider.merge.h0.d.b().newBuilder().protocols(java.util.Collections.singletonList(okhttp3.Protocol.HTTP_1_1)).connectionPool(new okhttp3.ConnectionPool(0, 1L, java.util.concurrent.TimeUnit.MILLISECONDS)).build();
        okhttp3.Request.Builder builderUrl = new okhttp3.Request.Builder().url(str);
        builderUrl.headers(okhttp3.Headers.of(linkedHashMap));
        okhttp3.Response responseExecute = okHttpClientBuild.newCall(builderUrl.build()).execute();
        try {
            if (responseExecute.body() == null) {
                responseExecute.close();
                return "";
            }
            java.lang.String strD = d(responseExecute.body().bytes());
            responseExecute.close();
            return strD;
        } catch (java.lang.Throwable th) {
            if (responseExecute != null) {
                try {
                    responseExecute.close();
                } catch (java.lang.Throwable th2) {
                    th.addSuppressed(th2);
                }
            }
            throw th;
        }
    }

    public static org.json.JSONObject i(java.lang.String str) {
        java.lang.String strTrim;
        if (str == null) {
            strTrim = "";
        } else {
            try {
                strTrim = str.trim();
            } catch (java.lang.Throwable unused) {
                return new org.json.JSONObject();
            }
        }
        return strTrim.startsWith("{") ? new org.json.JSONObject(strTrim) : new org.json.JSONObject();
    }

    public static java.lang.String m(java.lang.String str, java.util.HashMap map) {
        return (map == null || map.get(str) == null) ? "" : (java.lang.String) map.get(str);
    }

    public final java.lang.String a() {
        if (!android.text.TextUtils.isEmpty(this.b)) {
            return this.b;
        }
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        java.lang.String str = com.github.catvod.spider.merge.b0.f.q().b;
        return com.github.catvod.spider.merge.b2.a.j(sb, str != null ? str.replaceAll("/+$", "") : "", "/appv7/crypto.php");
    }

    public final org.json.JSONObject b(java.lang.String str, java.lang.String str2) throws org.json.JSONException {
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("key", this.a.a);
        if (str2 == null) {
            str2 = "";
        }
        jSONObject.put("raw", str2);
        java.lang.String strA = a();
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        sb.append(strA);
        java.lang.String strK = com.github.catvod.spider.merge.b2.a.k(sb, strA.contains("?") ? "&" : "?", "action=", str);
        java.lang.String string = jSONObject.toString();
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        linkedHashMap.put("content-type", "application/json");
        linkedHashMap.put("accept", "application/json");
        return new org.json.JSONObject(com.github.catvod.spider.merge.h0.d.l(strK, string, linkedHashMap).b());
    }

    public final void f(java.lang.String str) {
        org.json.JSONObject jSONObjectI = i(str);
        org.json.JSONObject jSONObjectI2 = i(str);
        java.lang.String strOptString = jSONObjectI2.optString("config");
        org.json.JSONObject jSONObjectOptJSONObject = jSONObjectI2.optJSONObject("ext");
        if (android.text.TextUtils.isEmpty(strOptString) && jSONObjectOptJSONObject != null) {
            strOptString = jSONObjectOptJSONObject.optString("config");
        }
        if (android.text.TextUtils.isEmpty(strOptString) && !android.text.TextUtils.isEmpty(str) && !str.trim().startsWith("{")) {
            strOptString = str.trim();
        }
        if (android.text.TextUtils.isEmpty(strOptString)) {
            strOptString = "AppV7Dsx";
        }
        this.b = jSONObjectI.optString("crypto");
        org.json.JSONObject jSONObjectOptJSONObject2 = jSONObjectI.optJSONObject("ext");
        if (android.text.TextUtils.isEmpty(this.b) && jSONObjectOptJSONObject2 != null) {
            this.b = jSONObjectOptJSONObject2.optString("crypto");
        }
        try {
            this.a = com.github.catvod.spider.merge.r0.a.h(strOptString, a());
        } catch (java.lang.Exception e) {
            java.lang.StringBuilder sbP = com.github.catvod.spider.merge.b2.a.p("AppV7 config not found: ", strOptString, ", ");
            sbP.append(e.getMessage());
            throw new java.lang.IllegalArgumentException(sbP.toString());
        }
    }

    public final java.lang.String g(java.lang.String str, java.lang.String str2) {
        if (android.text.TextUtils.isEmpty(str) || "null".equalsIgnoreCase(str.trim()) || android.text.TextUtils.isEmpty(str2)) {
            return "";
        }
        return j(str + str2);
    }

    public final java.util.LinkedHashMap h(java.lang.String str) {
        java.lang.String authority;
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        linkedHashMap.put("user-agent", this.a.k);
        linkedHashMap.put("accept-encoding", "gzip");
        linkedHashMap.put("connection", "Keep-Alive");
        try {
            authority = new java.net.URL(str).getAuthority();
        } catch (java.lang.Throwable unused) {
            authority = "";
        }
        if (!android.text.TextUtils.isEmpty(authority)) {
            linkedHashMap.put("host", authority);
        }
        return linkedHashMap;
    }

    public final java.lang.String j(java.lang.String str) {
        try {
            java.lang.String strE = e(str, h(str));
            java.lang.String strTrim = strE.trim();
            if (!strTrim.startsWith("{") && !strTrim.startsWith("[") && !strTrim.startsWith("http")) {
                strTrim = b("parse_decrypt", strTrim).optString("text");
                if (android.text.TextUtils.isEmpty(strTrim)) {
                    return strE;
                }
            }
            return strTrim;
        } catch (java.lang.Throwable unused) {
            return "";
        }
    }

    public final org.json.JSONObject k(java.lang.String str, org.json.JSONObject jSONObject) throws org.json.JSONException {
        java.lang.String authority;
        java.lang.String strD;
        if (this.a == null) {
            throw new java.lang.IllegalStateException("AppV7 not initialized");
        }
        org.json.JSONObject jSONObject2 = new org.json.JSONObject();
        jSONObject2.put("method", str);
        jSONObject2.put("data", jSONObject);
        jSONObject2.put("csrf", java.lang.System.currentTimeMillis());
        java.lang.String strOptString = b("encrypt", jSONObject2.toString()).optString("body");
        if (android.text.TextUtils.isEmpty(strOptString)) {
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            com.github.catvod.spider.merge.n.a aVar = this.a;
            throw new java.lang.IllegalStateException(com.github.catvod.spider.merge.b2.a.j(sb, aVar != null ? aVar.a : "", " encrypt empty"));
        }
        java.lang.String strG = com.github.catvod.spider.merge.b2.a.g(this.a.b.replaceAll("/+$", ""), "/v7/logs");
        int length = strOptString.length();
        com.github.catvod.spider.merge.n.a aVar2 = this.a;
        aVar2.getClass();
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        linkedHashMap.put("user-agent", aVar2.k);
        linkedHashMap.put("version", aVar2.c);
        linkedHashMap.put("accept-encoding", "gzip");
        linkedHashMap.put("version-number", aVar2.d);
        linkedHashMap.put("content-type", "text/plain");
        linkedHashMap.put("pk-id", aVar2.e);
        linkedHashMap.put("build-time", aVar2.f);
        linkedHashMap.put("platform", aVar2.i);
        linkedHashMap.put("platform-version", aVar2.j);
        java.util.LinkedHashMap linkedHashMap2 = new java.util.LinkedHashMap(linkedHashMap);
        try {
            authority = new java.net.URL(com.github.catvod.spider.merge.b2.a.g(this.a.b.replaceAll("/+$", ""), "/v7/logs")).getAuthority();
        } catch (java.lang.Throwable unused) {
            authority = "";
        }
        linkedHashMap2.put("host", authority);
        linkedHashMap2.put("content-length", java.lang.String.valueOf(length));
        okhttp3.Response responseK = com.github.catvod.spider.merge.h0.d.k(strG, okhttp3.RequestBody.create(c, strOptString), linkedHashMap2);
        try {
            if (responseK.body() == null) {
                responseK.close();
                strD = "";
            } else {
                strD = d(responseK.body().bytes());
                responseK.close();
            }
            org.json.JSONObject jSONObjectI = i(strD);
            if (jSONObjectI.length() > 0) {
                return jSONObjectI;
            }
            org.json.JSONObject jSONObjectB = b("decrypt", strD);
            org.json.JSONObject jSONObjectOptJSONObject = jSONObjectB.optJSONObject("data");
            if (jSONObjectOptJSONObject != null) {
                return jSONObjectOptJSONObject;
            }
            org.json.JSONObject jSONObjectI2 = i(jSONObjectB.optString("text"));
            if (jSONObjectI2.length() > 0) {
                return jSONObjectI2;
            }
            java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
            com.github.catvod.spider.merge.n.a aVar3 = this.a;
            throw new java.lang.IllegalStateException(com.github.catvod.spider.merge.b2.a.l(sb2, aVar3 != null ? aVar3.a : "", " ", str, " decrypt empty"));
        } catch (java.lang.Throwable th) {
            if (responseK != null) {
                try {
                    responseK.close();
                } catch (java.lang.Throwable th2) {
                    th.addSuppressed(th2);
                }
            }
            throw th;
        }
    }

    /* JADX WARN: Code duplicated, block: B:4:0x0011  */
    public final java.lang.String l(java.lang.String str, java.lang.String str2) throws org.json.JSONException {
        org.json.JSONObject jSONObjectC = c();
        jSONObjectC.put("url", str);
        if (android.text.TextUtils.isEmpty(str)) {
            str2 = "";
        } else {
            int iIndexOf = str.indexOf(45);
            if (iIndexOf <= 0 || str.substring(0, iIndexOf).contains("://")) {
                java.lang.String lowerCase = str.toLowerCase();
                if (lowerCase.contains("v.qq.com") || lowerCase.contains("qq.com")) {
                    str2 = "qq";
                } else if (lowerCase.contains("iqiyi.com") || lowerCase.contains("qiyi.com")) {
                    str2 = "qiyi";
                } else if (lowerCase.contains("youku.com")) {
                    str2 = "youku";
                } else if (lowerCase.contains("mgtv.com")) {
                    str2 = "mgtv";
                } else if (lowerCase.contains("bilibili.com") || lowerCase.contains("b23.tv")) {
                    str2 = "bilibili";
                } else if (android.text.TextUtils.isEmpty(str2)) {
                    str2 = "";
                }
            } else {
                str2 = str.substring(0, iIndexOf);
            }
        }
        jSONObjectC.put("player_code", str2);
        return k("secret_parse_api_url", jSONObjectC).optString("data");
    }
}
