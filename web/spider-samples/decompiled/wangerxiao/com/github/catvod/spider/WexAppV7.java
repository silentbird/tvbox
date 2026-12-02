package com.github.catvod.spider;

/* JADX INFO: compiled from: r8-map-id-965a0e50ca940651838d05ffe705b4d4f364170b53fd767c227eace650f76f7e */
/* JADX INFO: loaded from: /tmp/spider-analysis/wex_classes.dex */
public class WexAppV7 extends com.github.catvod.crawler.Spider {
    public final com.github.catvod.spider.merge.i.a a = new com.github.catvod.spider.merge.i.a();
    public final java.util.HashMap b = new java.util.HashMap();
    public final java.util.HashMap c = new java.util.HashMap();
    public java.lang.Throwable d;

    public static void a(java.util.ArrayList arrayList, java.lang.String str, java.lang.String str2, java.lang.String str3) {
        if (android.text.TextUtils.isEmpty(str3)) {
            return;
        }
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        arrayList2.add(new com.github.catvod.spider.merge.l.d("全部", ""));
        for (java.lang.String str4 : str3.split(",")) {
            if (!android.text.TextUtils.isEmpty(str4.trim())) {
                arrayList2.add(new com.github.catvod.spider.merge.l.d(str4.trim(), str4.trim()));
            }
        }
        arrayList.add(new com.github.catvod.spider.merge.l.e(str, str2, arrayList2));
    }

    public static org.json.JSONArray b(java.lang.String str, org.json.JSONObject jSONObject) {
        org.json.JSONArray jSONArrayOptJSONArray = jSONObject.optJSONArray(str);
        return jSONArrayOptJSONArray == null ? new org.json.JSONArray() : jSONArrayOptJSONArray;
    }

    public static org.json.JSONObject d(java.lang.String str) {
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

    public static java.lang.String e(java.lang.String str) {
        java.lang.String strOptString = d(str).optString("url");
        if (android.text.TextUtils.isEmpty(strOptString)) {
            strOptString = str == null ? "" : str.trim();
            if (!strOptString.startsWith("http")) {
                strOptString = "";
            }
        }
        if (android.text.TextUtils.isEmpty(strOptString)) {
            return "";
        }
        com.github.catvod.spider.merge.l.h hVar = new com.github.catvod.spider.merge.l.h();
        hVar.z(strOptString);
        hVar.o();
        return hVar.toString();
    }

    public static com.github.catvod.spider.merge.l.k f(org.json.JSONObject jSONObject) {
        com.github.catvod.spider.merge.l.k kVar = new com.github.catvod.spider.merge.l.k();
        kVar.i(jSONObject.optString("vod_id"));
        kVar.j(jSONObject.optString("vod_name"));
        kVar.k(jSONObject.optString("vod_pic"));
        kVar.n(jSONObject.optString("vod_remarks"));
        kVar.p(jSONObject.optString("vod_year"));
        kVar.f(jSONObject.optString("vod_area"));
        kVar.e(jSONObject.optString("vod_actor"));
        kVar.h(jSONObject.optString("vod_director"));
        kVar.g(jSONObject.optString("vod_content"));
        return kVar;
    }

    public final void c() {
        com.github.catvod.spider.merge.n.a aVar = this.a.a;
        if (android.text.TextUtils.isEmpty(aVar == null ? "" : aVar.b)) {
            java.lang.RuntimeException runtimeException = new java.lang.RuntimeException("AppV7 init incomplete");
            java.lang.Throwable th = this.d;
            if (th == null) {
                throw runtimeException;
            }
            runtimeException.initCause(th);
            throw runtimeException;
        }
    }

    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) throws org.json.JSONException {
        int i;
        c();
        int i2 = 1;
        try {
            i = java.lang.Integer.parseInt(str2);
        } catch (java.lang.Throwable unused) {
            i = 1;
        }
        com.github.catvod.spider.merge.i.a aVar = this.a;
        aVar.getClass();
        org.json.JSONObject jSONObjectC = com.github.catvod.spider.merge.i.a.c();
        jSONObjectC.put("pg", i);
        try {
            i2 = java.lang.Integer.parseInt(str);
        } catch (java.lang.Throwable unused2) {
        }
        jSONObjectC.put("tid", i2);
        jSONObjectC.put("class", com.github.catvod.spider.merge.i.a.m("class", map));
        jSONObjectC.put("area", com.github.catvod.spider.merge.i.a.m("area", map));
        jSONObjectC.put("lang", com.github.catvod.spider.merge.i.a.m("lang", map));
        jSONObjectC.put("year", com.github.catvod.spider.merge.i.a.m("year", map));
        jSONObjectC.put("order", android.text.TextUtils.isEmpty(com.github.catvod.spider.merge.i.a.m("order", map)) ? "最新" : com.github.catvod.spider.merge.i.a.m("order", map));
        org.json.JSONObject jSONObjectK = aVar.k("video_list", jSONObjectC);
        com.github.catvod.spider.merge.l.h hVar = new com.github.catvod.spider.merge.l.h();
        org.json.JSONArray jSONArrayB = b("data", jSONObjectK);
        java.util.ArrayList arrayList = new java.util.ArrayList();
        for (int i3 = 0; i3 < jSONArrayB.length(); i3++) {
            org.json.JSONObject jSONObjectOptJSONObject = jSONArrayB.optJSONObject(i3);
            if (jSONObjectOptJSONObject != null) {
                arrayList.add(f(jSONObjectOptJSONObject));
            }
        }
        hVar.B(arrayList);
        hVar.m(i, jSONObjectK.optInt("pagecount", Integer.MAX_VALUE), 21, Integer.MAX_VALUE);
        return hVar.toString();
    }

    public java.lang.String detailContent(java.util.List<java.lang.String> list) throws org.json.JSONException {
        int i;
        int i2;
        org.json.JSONArray jSONArray;
        java.lang.String str;
        int i3;
        com.github.catvod.spider.merge.l.k kVar;
        java.util.ArrayList arrayList;
        java.util.HashMap map;
        java.util.HashMap map2;
        java.lang.String str2;
        java.lang.String str3;
        boolean z;
        java.lang.String strB;
        java.util.ArrayList arrayList2;
        c();
        java.lang.String str4 = "";
        java.lang.String str5 = (list == null || list.isEmpty()) ? "" : list.get(0);
        com.github.catvod.spider.merge.i.a aVar = this.a;
        aVar.getClass();
        org.json.JSONObject jSONObjectC = com.github.catvod.spider.merge.i.a.c();
        try {
            i = java.lang.Integer.parseInt(str5);
        } catch (java.lang.Throwable unused) {
            i = 0;
        }
        jSONObjectC.put("id", i);
        jSONObjectC.put("sign_md5", aVar.a.g);
        jSONObjectC.put("apk_path", "/data/app/~~mLGfF_Nezy4R4TqUevJVlg==/" + aVar.a.e + "-NlNuzFF6p4657CBJv-ue4Q==/base.apk");
        try {
            i2 = java.lang.Integer.parseInt(aVar.a.h);
        } catch (java.lang.Throwable unused2) {
            i2 = 0;
        }
        jSONObjectC.put("apk_length", i2);
        org.json.JSONObject jSONObjectOptJSONObject = aVar.k("video_detail", jSONObjectC).optJSONObject("data");
        if (jSONObjectOptJSONObject == null) {
            jSONObjectOptJSONObject = new org.json.JSONObject();
        }
        org.json.JSONObject jSONObjectOptJSONObject2 = jSONObjectOptJSONObject.optJSONObject("vod_info");
        if (jSONObjectOptJSONObject2 == null) {
            jSONObjectOptJSONObject2 = new org.json.JSONObject();
        }
        com.github.catvod.spider.merge.l.k kVarF = f(jSONObjectOptJSONObject2);
        org.json.JSONArray jSONArrayB = b("vod_url_with_player", jSONObjectOptJSONObject2);
        java.util.HashMap map3 = this.b;
        map3.clear();
        java.util.HashMap map4 = this.c;
        map4.clear();
        java.util.ArrayList arrayList3 = new java.util.ArrayList();
        java.util.ArrayList arrayList4 = new java.util.ArrayList();
        int i4 = 0;
        while (i4 < jSONArrayB.length()) {
            org.json.JSONObject jSONObjectOptJSONObject3 = jSONArrayB.optJSONObject(i4);
            if (jSONObjectOptJSONObject3 == null) {
                jSONArray = jSONArrayB;
                str = str4;
                kVar = kVarF;
                map = map3;
                map2 = map4;
                arrayList = arrayList4;
                i3 = i4;
            } else {
                java.lang.String strOptString = jSONObjectOptJSONObject3.optString("name");
                java.lang.String strOptString2 = jSONObjectOptJSONObject3.optString("code");
                java.lang.String strOptString3 = jSONObjectOptJSONObject3.optString("url");
                java.lang.String strOptString4 = jSONObjectOptJSONObject3.optString("parse_api");
                java.lang.String str6 = "extra_parse_api";
                java.lang.String strOptString5 = jSONObjectOptJSONObject3.optString("extra_parse_api");
                jSONArray = jSONArrayB;
                java.lang.String str7 = "parse_secret";
                str = str4;
                boolean zOptBoolean = jSONObjectOptJSONObject3.optBoolean("parse_secret");
                i3 = i4;
                java.lang.String strOptString6 = jSONObjectOptJSONObject3.optString("headers");
                java.lang.String strOptString7 = jSONObjectOptJSONObject3.optString("link_features");
                java.lang.String strOptString8 = jSONObjectOptJSONObject3.optString("un_link_features");
                kVar = kVarF;
                org.json.JSONArray jSONArrayOptJSONArray = jSONObjectOptJSONObject3.optJSONArray("core_params");
                java.lang.String string = jSONArrayOptJSONArray == null ? str : jSONArrayOptJSONArray.toString();
                java.util.HashMap map5 = map4;
                java.lang.String strB2 = com.github.catvod.spider.merge.e0.o.b(strOptString);
                if (android.text.TextUtils.isEmpty(strB2)) {
                    map = map3;
                    arrayList = arrayList4;
                    map2 = map5;
                } else {
                    arrayList3.add(strB2);
                    java.util.ArrayList arrayList5 = new java.util.ArrayList();
                    java.util.HashMap map6 = map3;
                    java.lang.String str8 = "#";
                    java.lang.String[] strArrSplit = com.github.catvod.spider.merge.e0.o.b(strOptString3).split("#");
                    java.util.ArrayList arrayList6 = arrayList4;
                    int length = strArrSplit.length;
                    int i5 = 0;
                    while (i5 < length) {
                        int i6 = i5;
                        java.lang.String str9 = strArrSplit[i6];
                        if (android.text.TextUtils.isEmpty(str9)) {
                            str2 = str6;
                            str3 = str7;
                            z = zOptBoolean;
                            arrayList2 = arrayList5;
                        } else {
                            java.lang.String[] strArrSplit2 = str9.split("\\$", 2);
                            java.lang.String str10 = strArrSplit2.length > 1 ? strArrSplit2[0] : str;
                            java.util.ArrayList arrayList7 = arrayList5;
                            java.lang.String str11 = strArrSplit2.length > 1 ? strArrSplit2[1] : strArrSplit2[0];
                            java.lang.StringBuilder sbO = com.github.catvod.spider.merge.b2.a.o(str10, "$");
                            try {
                                org.json.JSONObject jSONObject = new org.json.JSONObject();
                                jSONObject.put("name", com.github.catvod.spider.merge.e0.o.b(strOptString));
                                jSONObject.put("code", com.github.catvod.spider.merge.e0.o.b(strOptString2));
                                jSONObject.put("url", com.github.catvod.spider.merge.e0.o.b(str11));
                                jSONObject.put("parse_api", com.github.catvod.spider.merge.e0.o.b(strOptString4));
                                jSONObject.put(str6, com.github.catvod.spider.merge.e0.o.b(strOptString5));
                                jSONObject.put(str7, zOptBoolean);
                                jSONObject.put("headers", com.github.catvod.spider.merge.e0.o.b(strOptString6));
                                jSONObject.put("link_features", com.github.catvod.spider.merge.e0.o.b(strOptString7));
                                jSONObject.put("un_link_features", com.github.catvod.spider.merge.e0.o.b(strOptString8));
                                jSONObject.put("core_params", android.text.TextUtils.isEmpty(string) ? new org.json.JSONArray() : new org.json.JSONArray(string));
                                java.lang.String string2 = jSONObject.toString();
                                str2 = str6;
                                str3 = str7;
                                try {
                                    java.nio.charset.Charset charset = java.nio.charset.StandardCharsets.UTF_8;
                                    z = zOptBoolean;
                                    try {
                                        javax.crypto.spec.SecretKeySpec secretKeySpec = new javax.crypto.spec.SecretKeySpec("0123456789abcdef".getBytes(charset), "AES");
                                        javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/ECB/PKCS5Padding");
                                        cipher.init(1, secretKeySpec);
                                        strB = android.util.Base64.encodeToString(cipher.doFinal(string2.getBytes(charset)), 2);
                                    } catch (java.lang.Throwable unused3) {
                                        strB = com.github.catvod.spider.merge.e0.o.b(str11);
                                    }
                                } catch (java.lang.Throwable unused4) {
                                    z = zOptBoolean;
                                    strB = com.github.catvod.spider.merge.e0.o.b(str11);
                                    sbO.append(strB);
                                    arrayList2 = arrayList7;
                                    arrayList2.add(sbO.toString());
                                    i5 = i6 + 1;
                                    arrayList5 = arrayList2;
                                    length = length;
                                    str8 = str8;
                                    str6 = str2;
                                    str7 = str3;
                                    zOptBoolean = z;
                                }
                            } catch (java.lang.Throwable unused5) {
                                str2 = str6;
                                str3 = str7;
                            }
                            sbO.append(strB);
                            arrayList2 = arrayList7;
                            arrayList2.add(sbO.toString());
                        }
                        i5 = i6 + 1;
                        arrayList5 = arrayList2;
                        length = length;
                        str8 = str8;
                        str6 = str2;
                        str7 = str3;
                        zOptBoolean = z;
                    }
                    arrayList = arrayList6;
                    arrayList.add(android.text.TextUtils.join(str8, arrayList5));
                    map = map6;
                    map.put(strB2, com.github.catvod.spider.merge.e0.o.b(strOptString4));
                    map2 = map5;
                    map2.put(strB2, com.github.catvod.spider.merge.e0.o.b(strOptString5));
                }
            }
            i4 = i3 + 1;
            arrayList4 = arrayList;
            map3 = map;
            map4 = map2;
            str4 = str;
            kVarF = kVar;
            arrayList3 = arrayList3;
            jSONArrayB = jSONArray;
        }
        com.github.catvod.spider.merge.l.k kVar2 = kVarF;
        kVar2.l(android.text.TextUtils.join("$$$", arrayList3));
        kVar2.m(android.text.TextUtils.join("$$$", arrayList4));
        return com.github.catvod.spider.merge.l.h.p(kVar2);
    }

    public java.lang.String homeContent(boolean z) throws org.json.JSONException {
        c();
        com.github.catvod.spider.merge.i.a aVar = this.a;
        aVar.getClass();
        org.json.JSONObject jSONObjectK = aVar.k("nav", com.github.catvod.spider.merge.i.a.c());
        java.util.ArrayList arrayList = new java.util.ArrayList();
        org.json.JSONArray jSONArrayB = b("data", jSONObjectK);
        for (int i = 0; i < jSONArrayB.length(); i++) {
            org.json.JSONObject jSONObjectOptJSONObject = jSONArrayB.optJSONObject(i);
            if (jSONObjectOptJSONObject != null) {
                arrayList.add(new com.github.catvod.spider.merge.l.b(jSONObjectOptJSONObject.optString("type_id"), jSONObjectOptJSONObject.optString("type_name"), null));
            }
        }
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        org.json.JSONArray jSONArrayB2 = b("data", jSONObjectK);
        for (int i2 = 0; i2 < jSONArrayB2.length(); i2++) {
            org.json.JSONObject jSONObjectOptJSONObject2 = jSONArrayB2.optJSONObject(i2);
            if (jSONObjectOptJSONObject2 != null) {
                org.json.JSONObject jSONObjectOptJSONObject3 = jSONObjectOptJSONObject2.optJSONObject("type_extend");
                if (jSONObjectOptJSONObject3 == null) {
                    jSONObjectOptJSONObject3 = new org.json.JSONObject();
                }
                java.util.ArrayList arrayList3 = new java.util.ArrayList();
                a(arrayList3, "class", "类型", jSONObjectOptJSONObject3.optString("class"));
                a(arrayList3, "area", "地区", jSONObjectOptJSONObject3.optString("area"));
                a(arrayList3, "lang", "语言", jSONObjectOptJSONObject3.optString("lang"));
                a(arrayList3, "year", "年份", jSONObjectOptJSONObject3.optString("year"));
                a(arrayList3, "order", "排序", "最新,最热,评分");
                linkedHashMap.put(jSONObjectOptJSONObject2.optString("type_id"), arrayList3);
            }
        }
        return com.github.catvod.spider.merge.l.h.x(arrayList, arrayList2, linkedHashMap);
    }

    public void init(android.content.Context context, java.lang.String str) {
        try {
            this.a.f(str);
            this.d = null;
        } catch (java.lang.Throwable th) {
            this.d = th;
        }
    }

    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) {
        com.github.catvod.spider.merge.e0.o oVar;
        c();
        try {
            java.nio.charset.Charset charset = java.nio.charset.StandardCharsets.UTF_8;
            javax.crypto.spec.SecretKeySpec secretKeySpec = new javax.crypto.spec.SecretKeySpec("0123456789abcdef".getBytes(charset), "AES");
            javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/ECB/PKCS5Padding");
            cipher.init(2, secretKeySpec);
            org.json.JSONObject jSONObject = new org.json.JSONObject(new java.lang.String(cipher.doFinal(android.util.Base64.decode(str2, 2)), charset));
            oVar = new com.github.catvod.spider.merge.e0.o();
            oVar.a = "";
            oVar.b = "";
            oVar.c = "";
            oVar.d = "";
            jSONObject.optString("name");
            oVar.a = jSONObject.optString("code");
            oVar.b = jSONObject.optString("url");
            oVar.c = jSONObject.optString("parse_api");
            oVar.d = jSONObject.optString("extra_parse_api");
            jSONObject.optBoolean("parse_secret");
            jSONObject.optString("headers");
            jSONObject.optString("link_features");
            jSONObject.optString("un_link_features");
            org.json.JSONArray jSONArrayOptJSONArray = jSONObject.optJSONArray("core_params");
            if (jSONArrayOptJSONArray == null) {
                jSONObject.optString("core_params");
            } else {
                jSONArrayOptJSONArray.toString();
            }
        } catch (java.lang.Throwable unused) {
            oVar = null;
        }
        if (oVar != null) {
            str2 = com.github.catvod.spider.merge.e0.o.b(oVar.b);
        }
        java.lang.String strB = oVar == null ? (java.lang.String) this.b.get(str) : com.github.catvod.spider.merge.e0.o.b(oVar.c);
        java.lang.String strB2 = oVar == null ? (java.lang.String) this.c.get(str) : com.github.catvod.spider.merge.e0.o.b(oVar.d);
        if (oVar != null && !android.text.TextUtils.isEmpty(oVar.a)) {
            str = oVar.a;
        }
        if (android.text.TextUtils.isEmpty(strB) && android.text.TextUtils.isEmpty(strB2)) {
            if (!str2.startsWith("http")) {
                return com.github.catvod.spider.merge.l.h.d("缺少parse_api且播放地址不是http");
            }
            com.github.catvod.spider.merge.l.h hVar = new com.github.catvod.spider.merge.l.h();
            hVar.z(str2);
            hVar.o();
            return hVar.toString();
        }
        boolean zIsEmpty = android.text.TextUtils.isEmpty(str2);
        com.github.catvod.spider.merge.i.a aVar = this.a;
        if (!zIsEmpty) {
            try {
                java.lang.String strL = aVar.l(str2, str);
                if (!android.text.TextUtils.isEmpty(strL)) {
                    str2 = strL;
                }
            } catch (java.lang.Throwable unused2) {
            }
        }
        java.lang.String strG = android.text.TextUtils.isEmpty(strB) ? "" : aVar.g(strB, str2);
        java.lang.String strE = e(strG);
        if (!android.text.TextUtils.isEmpty(strE)) {
            return strE;
        }
        if (!android.text.TextUtils.isEmpty(strB2) && !strB2.equals(strB)) {
            java.lang.String strG2 = aVar.g(strB2, str2);
            java.lang.String strE2 = e(strG2);
            if (!android.text.TextUtils.isEmpty(strE2)) {
                return strE2;
            }
            try {
                java.lang.String strOptString = d(strG2).optString("data");
                if (!android.text.TextUtils.isEmpty(strOptString)) {
                    java.lang.String strTrim = strOptString.trim();
                    if (strTrim.indexOf(37) >= 0) {
                        strTrim = java.net.URLDecoder.decode(strTrim.replace(org.slf4j.Marker.ANY_NON_NULL_MARKER, "%2B"), "UTF-8");
                    }
                    if (strTrim.startsWith("http")) {
                        strG2 = aVar.j(strTrim);
                    }
                }
            } catch (java.lang.Throwable unused3) {
            }
            strG = strG2;
            java.lang.String strE3 = e(strG);
            if (!android.text.TextUtils.isEmpty(strE3)) {
                return strE3;
            }
        }
        java.lang.String strOptString2 = d(strG).optString("msg");
        if (android.text.TextUtils.isEmpty(strOptString2)) {
            strOptString2 = "解析失败";
        }
        return com.github.catvod.spider.merge.l.h.d(strOptString2);
    }

    public java.lang.String searchContent(java.lang.String str, boolean z) {
        return searchContent(str, z, "1");
    }

    public java.lang.String searchContent(java.lang.String str, boolean z, java.lang.String str2) throws org.json.JSONException {
        int i;
        c();
        try {
            i = java.lang.Integer.parseInt(str2);
        } catch (java.lang.Throwable unused) {
            i = 1;
        }
        com.github.catvod.spider.merge.i.a aVar = this.a;
        aVar.getClass();
        org.json.JSONObject jSONObjectC = com.github.catvod.spider.merge.i.a.c();
        jSONObjectC.put("pg", i);
        jSONObjectC.put("text", str);
        org.json.JSONObject jSONObjectK = aVar.k("search", jSONObjectC);
        com.github.catvod.spider.merge.l.h hVar = new com.github.catvod.spider.merge.l.h();
        org.json.JSONArray jSONArrayB = b("data", jSONObjectK);
        java.util.ArrayList arrayList = new java.util.ArrayList();
        for (int i2 = 0; i2 < jSONArrayB.length(); i2++) {
            org.json.JSONObject jSONObjectOptJSONObject = jSONArrayB.optJSONObject(i2);
            if (jSONObjectOptJSONObject != null) {
                arrayList.add(f(jSONObjectOptJSONObject));
            }
        }
        hVar.B(arrayList);
        hVar.m(i, jSONObjectK.optInt("pagecount", Integer.MAX_VALUE), 21, Integer.MAX_VALUE);
        return hVar.toString();
    }
}
