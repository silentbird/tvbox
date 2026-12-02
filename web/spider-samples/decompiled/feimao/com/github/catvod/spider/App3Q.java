package com.github.catvod.spider;

/* JADX INFO: loaded from: /private/tmp/spider-analysis/feimao/classes.dex */
public class App3Q extends com.github.catvod.crawler.Spider {
    private java.lang.String a;
    private java.lang.String b;
    private java.lang.String c;
    private static final java.lang.String e = "SF-C3B2B41F6EFFFF9869176CF68F6790E8F07506FC88632C94B4F5F0430D5498CA";
    private static final java.lang.String f = "com.sunshine.tv";
    private static final java.lang.String g = "SK-thanks";
    private static final java.lang.String h = "4";
    private static final java.util.Random d = new java.util.Random();

    private java.lang.String a(java.lang.String str) {
        try {
            return new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(this.a + str, b())).toString();
        } catch (java.lang.Exception e2) {
            e2.printStackTrace();
            return "";
        }
    }

    private java.util.HashMap<java.lang.String, java.lang.String> b() {
        java.lang.String upperCase;
        java.util.HashMap<java.lang.String, java.lang.String> map = new java.util.HashMap<>();
        map.put("user-agent", "okhttp/4.12.0");
        java.lang.String strA = "x-ave";
        java.lang.String str = h;
        map.put(strA, str);
        java.lang.String strA2 = "x-aid";
        java.lang.String str2 = f;
        map.put(strA2, str2);
        map.put("x-time", this.b);
        map.put("x-nonc", this.c);
        java.lang.String strA3 = "x-sign";
        java.lang.String str3 = this.b;
        try {
            byte b = -115;
            byte[] bArrDigest = java.security.MessageDigest.getInstance("SHA-256").digest(java.lang.String.format("finger=%s&id=%s&nonce=%s&sk=%s&time=%s&v=%s", e, str2, this.c, g, str3, str).getBytes());
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            int length = bArrDigest.length;
            int i = 0;
            while (i < length) {
                sb.append(java.lang.String.format("��M", java.lang.Byte.valueOf(bArrDigest[i])));
                i++;
                b = -115;
            }
            upperCase = sb.toString().toUpperCase();
        } catch (java.lang.Exception unused) {
            upperCase = "";
        }
        map.put(strA3, upperCase);
        map.put("x-device-id", "0b4328287a5d953e");
        map.put("x-device-brand", "OnePlus");
        map.put("x-device-model", "HD1900");
        map.put("x-update-id", "73dc2ffc-8350-c022-fac9-da982c95f513");
        return map;
    }

    private java.lang.String c(java.lang.String str) {
        try {
            java.util.regex.Matcher matcher = java.util.regex.Pattern.compile("_0x1\\s*=\\s*\\[(.*?)\\];").matcher(str);
            if (!matcher.find()) {
                java.lang.System.out.println("未匹配到JS中的组，解析失败");
                return "";
            }
            java.lang.String[] strArrSplit = matcher.group(1).split(",");
            java.lang.String strTrim = strArrSplit[0].replaceAll("['\"]", "").trim();
            java.lang.String strTrim2 = strArrSplit[1].replaceAll("['\"]", "").trim();
            java.lang.String str2 = java.lang.String.format("%s:%s:%s:%s", strTrim, strTrim2, strArrSplit[2].replaceAll("['\"]", "").trim(), strArrSplit[3].replaceAll("['\"]", "").trim());
            long jCharAt = 0;
            int length = str2.length();
            for (int i = 0; i < length; i++) {
                jCharAt = (((jCharAt << 5) - jCharAt) + ((long) str2.charAt(i))) & 4294967295L;
            }
            return java.lang.String.format("%s:%s:%s", strTrim, java.lang.Long.toHexString(java.lang.Math.abs(jCharAt)), strTrim2.substring(0, 8));
        } catch (java.lang.Exception e2) {
            java.lang.System.out.println("异常信息：" + e2.getMessage());
            e2.printStackTrace();
            return "";
        }
    }

    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) {
        new java.util.ArrayList();
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        com.github.catvod.spider.merge.p001b.t.a(new byte[]{-45, 72, -76, 33, 76, -92, -59, -40, -45, 72, -76, 56, 77, -78, -60, -60, -120, 76, -74, 103, 20, -69, -55, -105, -120, 80, -76, 45, 61, -70, -52, -59, -103, 20}, new byte[]{-4, 41, -60, 72, 98, -44, -83, -88}, sb, str);
        com.github.catvod.spider.merge.p001b.t.a(new byte[]{64, 113, 27, -122, 48, -36}, new byte[]{102, 1, 122, -31, 85, -31, -92, 34}, sb, str2);
        java.util.List<com.github.catvod.spider.merge.p002c.i> vodList = parseVodList(new org.json.JSONObject(a(com.github.catvod.spider.merge.p001b.r.a(new byte[]{26, 44, -120, -39, 112, -48, -97, -118, 72, 44}, new byte[]{60, 95, -25, -85, 4, -19, -9, -29}, sb))).optJSONArray("data"));
        com.github.catvod.spider.merge.p002c.f fVar = new com.github.catvod.spider.merge.p002c.f();
        fVar.q(java.lang.Integer.valueOf(str2).intValue(), 0, 0, 0);
        fVar.I(vodList);
        return fVar.toString();
    }

    public java.lang.String detailContent(java.util.List<java.lang.String> list) {
        java.lang.String strA;
        com.github.catvod.spider.merge.p002c.i iVar = new com.github.catvod.spider.merge.p002c.i();
        try {
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            char c = 0;
            int i = 1;
            char c2 = 3;
            int i2 = 8;
            sb.append("/api.php/app/vod/get_detail?vod_id=");
            sb.append(list.get(0));
            org.json.JSONObject jSONObject = new org.json.JSONObject(a(sb.toString()));
            org.json.JSONObject jSONObjectOptJSONObject = jSONObject.optJSONArray("data").optJSONObject(0);
            iVar.g(list.get(0));
            iVar.h(jSONObjectOptJSONObject.optString("vod_name"));
            iVar.i(jSONObjectOptJSONObject.optString("vod_pic"));
            iVar.b(jSONObjectOptJSONObject.optString("vod_class"));
            iVar.l(jSONObjectOptJSONObject.optString("vod_remarks"));
            iVar.e(jSONObjectOptJSONObject.optString("vod_content").trim());
            iVar.c(jSONObjectOptJSONObject.optString("vod_actor"));
            iVar.f(jSONObjectOptJSONObject.optString("vod_director"));
            java.lang.String strOptString = jSONObjectOptJSONObject.optString("vod_name");
            java.util.HashMap map = new java.util.HashMap();
            org.json.JSONArray jSONArrayOptJSONArray = jSONObject.optJSONArray("vodplayer");
            if (jSONArrayOptJSONArray != null) {
                int i3 = 0;
                while (i3 < jSONArrayOptJSONArray.length()) {
                    org.json.JSONObject jSONObject2 = jSONArrayOptJSONArray.getJSONObject(i3);
                    byte[] bArr = new byte[4];
                    bArr[0] = 121;
                    bArr[1] = 65;
                    bArr[2] = -123;
                    bArr[c2] = -119;
                    byte[] bArr2 = new byte[i2];
                    bArr2[0] = 31;
                    bArr2[1] = 51;
                    bArr2[2] = -22;
                    bArr2[c2] = -28;
                    bArr2[4] = -127;
                    bArr2[5] = 60;
                    bArr2[6] = -4;
                    bArr2[7] = -117;
                    java.lang.String strOptString2 = jSONObject2.optString(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2));
                    byte[] bArr3 = new byte[4];
                    bArr3[0] = -25;
                    bArr3[1] = 31;
                    bArr3[2] = -65;
                    bArr3[c2] = -25;
                    map.put(strOptString2, jSONObject2.optString(com.github.catvod.spider.merge.p000a.a.a(bArr3, new byte[]{-108, 119, -48, -112, -48, -75, -83, 41})));
                    i3++;
                    c2 = 3;
                    i2 = 8;
                }
            }
            java.lang.String strOptString3 = jSONObjectOptJSONObject.optString("vod_play_from");
            java.lang.String strOptString4 = jSONObjectOptJSONObject.optString("vod_play_url");
            java.lang.String[] strArrSplit = strOptString3.split("\\$\\$\\$");
            java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
            java.lang.String[] strArrSplit2 = strOptString4.split("\\$\\$\\$");
            for (java.lang.String str : strArrSplit) {
                java.lang.String str2 = (java.lang.String) map.get(str);
                if (str2 != null) {
                    sb2.append(str2);
                    strA = "$$$";
                } else {
                    sb2.append(str);
                    strA = "$$$";
                }
                sb2.append(strA);
            }
            if (sb2.length() > 0) {
                sb2.delete(sb2.length() - 3, sb2.length());
            }
            java.lang.StringBuilder sb3 = new java.lang.StringBuilder();
            int i4 = 0;
            while (i4 < strArrSplit2.length) {
                java.lang.String str3 = i4 < strArrSplit.length ? strArrSplit[i4] : "";
                java.lang.String str4 = strArrSplit2[i4];
                byte[] bArr4 = new byte[i];
                bArr4[c] = -114;
                byte[] bArr5 = new byte[8];
                bArr5[c] = -83;
                bArr5[i] = 108;
                bArr5[2] = 21;
                bArr5[3] = -84;
                bArr5[4] = 16;
                bArr5[5] = -31;
                bArr5[6] = 109;
                bArr5[7] = 29;
                java.lang.String[] strArrSplit3 = str4.split(com.github.catvod.spider.merge.p000a.a.a(bArr4, bArr5));
                java.lang.StringBuilder sb4 = new java.lang.StringBuilder();
                int i5 = 0;
                while (i5 < strArrSplit3.length) {
                    java.lang.String[] strArr = strArrSplit;
                    java.lang.String[] strArrSplit4 = strArrSplit3[i5].split("\\$");
                    java.lang.String str5 = strArrSplit4[0];
                    java.lang.String[] strArr2 = strArrSplit2;
                    java.lang.String str6 = str5 + "$" + strArrSplit4[1] + "@" + str3 + "@" + strOptString + "@" + (str5.replaceAll("\\D+", "").isEmpty() ? "1" : str5.replaceAll("\\D+", ""));
                    if (sb4.length() > 0) {
                        sb4.append("#");
                    }
                    sb4.append(str6);
                    i5++;
                    strArrSplit = strArr;
                    strArrSplit2 = strArr2;
                }
                java.lang.String[] strArr3 = strArrSplit;
                java.lang.String[] strArr4 = strArrSplit2;
                if (sb3.length() > 0 && sb4.length() > 0) {
                    sb3.append("$$$");
                }
                sb3.append((java.lang.CharSequence) sb4);
                i4++;
                strArrSplit = strArr3;
                strArrSplit2 = strArr4;
                c = 0;
                i = 1;
            }
            iVar.j(sb2.toString());
            iVar.k(sb3.toString());
        } catch (java.lang.Exception e2) {
            e2.printStackTrace();
        }
        return com.github.catvod.spider.merge.p002c.f.w(iVar);
    }

    public java.lang.String homeContent(boolean z) throws org.json.JSONException {
        java.util.ArrayList arrayList = new java.util.ArrayList();
        new java.util.ArrayList();
        org.json.JSONArray jSONArray = new org.json.JSONArray();
        org.json.JSONObject jSONObject = new org.json.JSONObject(a("/api.php/app/index/home")).getJSONObject("data");
        org.json.JSONArray jSONArrayOptJSONArray = jSONObject.optJSONArray("categories");
        org.json.JSONArray jSONArrayOptJSONArray2 = jSONObject.optJSONArray("recommend");
        int i = 0;
        int i2 = 0;
        while (true) {
            jSONArrayOptJSONArray.getClass();
            if (i2 >= jSONArrayOptJSONArray.length()) {
                break;
            }
            java.lang.String string = jSONArrayOptJSONArray.getJSONObject(i2).getString("type_name");
            arrayList.add(new com.github.catvod.spider.merge.p002c.a(string, string, null));
            i2++;
        }
        while (true) {
            jSONArrayOptJSONArray2.getClass();
            if (i >= jSONArrayOptJSONArray2.length()) {
                return com.github.catvod.spider.merge.p002c.f.A(arrayList, parseVodList(jSONArray));
            }
            jSONArray.put(jSONArrayOptJSONArray2.getJSONObject(i));
            i++;
        }
    }

    public void init(android.content.Context context, java.lang.String str) {
        if (str == null || str.isEmpty()) {
            str = "https://qqqys.com";
        }
        this.a = str;
        this.b = java.lang.String.valueOf(java.lang.System.currentTimeMillis() / 1000);
        this.c = java.lang.String.valueOf(d.nextInt(999) + 1);
    }

    public java.util.List<com.github.catvod.spider.merge.p002c.i> parseVodList(org.json.JSONArray jSONArray) {
        java.util.ArrayList arrayList = new java.util.ArrayList();
        int i = 0;
        while (true) {
            try {
                jSONArray.getClass();
                if (i >= jSONArray.length()) {
                    break;
                }
                org.json.JSONObject jSONObject = jSONArray.getJSONObject(i);
                arrayList.add(new com.github.catvod.spider.merge.p002c.i(jSONObject.optString("vod_id"), jSONObject.optString("vod_name"), jSONObject.optString("vod_pic"), jSONObject.optString("vod_remarks")));
                i++;
            } catch (java.lang.Exception unused) {
            }
        }
        return arrayList;
    }

    /* JADX WARN: Code duplicated, block: B:138:0x061e A[SYNTHETIC] */
    /* JADX WARN: Code duplicated, block: B:139:0x0659 A[SYNTHETIC] */
    /* JADX WARN: Code duplicated, block: B:64:0x058e  */
    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) {
        java.lang.String strTrim;
        byte[] bArr;
        byte[] bArr2;
        try {
            byte b = 3;
            byte b2 = 4;
            int i = 5;
            java.lang.String[] strArrSplit = str2.split("@");
            java.lang.String strTrim2 = strArrSplit[0].trim();
            java.lang.String strTrim3 = strArrSplit[1].trim();
            java.lang.String strTrim4 = strArrSplit[2].trim();
            java.lang.String strTrim5 = strArrSplit[3].trim();
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            sb.append(com.github.catvod.spider.Proxy.getUrl());
            sb.append("?do=danmu&vodName=");
            sb.append(strTrim4);
            byte b3 = 100;
            sb.append("&vodIndex=");
            sb.append(strTrim5);
            sb.append("&vodUrl=");
            java.lang.String string = sb.toString();
            if (strTrim2.matches(".*(m3u8|mp4|flv|avi|mov|mkv).*")) {
                com.github.catvod.spider.merge.p002c.f fVarH = com.github.catvod.spider.merge.p002c.f.h();
                fVarH.F(strTrim2);
                fVarH.b(string);
                return fVarH.v();
            }
            java.lang.String string2 = "";
            java.lang.String str3 = "";
            int i2 = 0;
            while (i2 < b) {
                try {
                    byte[] bArr3 = new byte[i];
                    bArr3[0] = -49;
                    bArr3[1] = 30;
                    bArr3[2] = b3;
                    bArr3[b] = 94;
                    bArr3[b2] = -108;
                    try {
                        byte[] bArr4 = new byte[8];
                        bArr4[0] = -102;
                        bArr4[1] = 74;
                        bArr4[2] = 34;
                        bArr4[b] = 115;
                        bArr4[b2] = -84;
                        bArr4[i] = -87;
                        try {
                            bArr4[6] = 27;
                            try {
                                bArr4[7] = -92;
                                java.lang.String strEncode = java.net.URLEncoder.encode(strTrim2, com.github.catvod.spider.merge.p000a.a.a(bArr3, bArr4));
                                java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
                                sb2.append(this.a);
                                byte[] bArr5 = new byte[29];
                                bArr5[0] = 113;
                                bArr5[1] = 16;
                                bArr5[2] = 1;
                                bArr5[b] = 76;
                                bArr5[b2] = -85;
                                bArr5[i] = 112;
                                bArr5[6] = -4;
                                bArr5[7] = -22;
                                bArr5[8] = 113;
                                bArr5[9] = 16;
                                try {
                                    bArr5[10] = 1;
                                    bArr5[11] = 85;
                                    bArr5[12] = -86;
                                    bArr5[13] = 100;
                                    bArr5[14] = -15;
                                    bArr5[15] = -7;
                                    bArr5[16] = 49;
                                    bArr5[17] = 21;
                                    bArr5[18] = 20;
                                    bArr5[19] = 10;
                                    bArr5[20] = -16;
                                    bArr5[21] = 114;
                                    bArr5[22] = -8;
                                    bArr5[23] = -75;
                                    bArr5[24] = 97;
                                    bArr5[25] = b2;
                                    bArr5[26] = b;
                                    bArr5[27] = 73;
                                    bArr5[28] = -72;
                                    byte[] bArr6 = new byte[8];
                                    bArr6[0] = 94;
                                    bArr6[1] = 113;
                                    bArr6[2] = 113;
                                    bArr6[b] = 37;
                                    bArr6[4] = -123;
                                    bArr6[5] = 0;
                                    try {
                                        bArr6[6] = -108;
                                        bArr6[7] = -102;
                                        sb2.append(com.github.catvod.spider.merge.p000a.a.a(bArr5, bArr6));
                                        sb2.append(strEncode);
                                        byte[] bArr7 = new byte[9];
                                        bArr7[0] = 42;
                                        bArr7[1] = -99;
                                        bArr7[2] = 125;
                                        bArr7[b] = -66;
                                        bArr7[4] = 123;
                                        bArr7[5] = -31;
                                        bArr7[6] = -111;
                                        bArr7[7] = -123;
                                        bArr7[8] = 49;
                                        byte[] bArr8 = new byte[8];
                                        bArr8[0] = 12;
                                        bArr8[1] = -21;
                                        bArr8[2] = 18;
                                        bArr8[b] = -38;
                                        bArr8[4] = 61;
                                        bArr8[5] = -109;
                                        bArr8[6] = -2;
                                        try {
                                            bArr8[7] = -24;
                                            sb2.append(com.github.catvod.spider.merge.p000a.a.a(bArr7, bArr8));
                                            sb2.append(strTrim3);
                                            sb2.append(string2);
                                            java.lang.String strL = com.github.catvod.spider.merge.p011m.c.l(sb2.toString(), b());
                                            if (strL == null || strL.trim().isEmpty()) {
                                                b3 = 100;
                                            } else {
                                                org.json.JSONObject jSONObject = new org.json.JSONObject(strL);
                                                byte[] bArr9 = new byte[4];
                                                bArr9[0] = 17;
                                                bArr9[1] = 100;
                                                bArr9[2] = -60;
                                                bArr9[b] = 108;
                                                byte[] bArr10 = new byte[8];
                                                bArr10[0] = 114;
                                                bArr10[1] = 11;
                                                bArr10[2] = -96;
                                                bArr10[b] = 9;
                                                bArr10[4] = 41;
                                                bArr10[5] = 86;
                                                bArr10[6] = -81;
                                                bArr10[7] = 26;
                                                if (jSONObject.optInt(com.github.catvod.spider.merge.p000a.a.a(bArr9, bArr10), -1) == 2) {
                                                    try {
                                                        byte[] bArr11 = new byte[9];
                                                        bArr11[0] = -72;
                                                        bArr11[1] = -78;
                                                        bArr11[2] = -42;
                                                        bArr11[b] = 116;
                                                        bArr11[4] = 25;
                                                        bArr11[5] = 16;
                                                        bArr11[6] = 77;
                                                        bArr11[7] = 1;
                                                        bArr11[8] = -66;
                                                        byte[] bArr12 = new byte[8];
                                                        bArr12[0] = -37;
                                                        bArr12[1] = -38;
                                                        bArr12[2] = -73;
                                                        bArr12[b] = 24;
                                                        bArr12[4] = 117;
                                                        bArr12[5] = 117;
                                                        bArr12[6] = 35;
                                                        bArr12[7] = 102;
                                                        if (jSONObject.has(com.github.catvod.spider.merge.p000a.a.a(bArr11, bArr12))) {
                                                            byte[] bArr13 = new byte[9];
                                                            bArr13[0] = -67;
                                                            bArr13[1] = 8;
                                                            bArr13[2] = 6;
                                                            bArr13[b] = 70;
                                                            bArr13[4] = 40;
                                                            bArr13[5] = -1;
                                                            bArr13[6] = 7;
                                                            bArr13[7] = 4;
                                                            bArr13[8] = -69;
                                                            byte[] bArr14 = new byte[8];
                                                            bArr14[0] = -34;
                                                            bArr14[1] = 96;
                                                            bArr14[2] = 103;
                                                            bArr14[b] = 42;
                                                            bArr14[4] = 68;
                                                            bArr14[5] = -102;
                                                            bArr14[6] = 105;
                                                            bArr14[7] = 99;
                                                            java.lang.String strTrim6 = jSONObject.optString(com.github.catvod.spider.merge.p000a.a.a(bArr13, bArr14)).trim();
                                                            if (strTrim6.isEmpty()) {
                                                                b3 = 100;
                                                                strTrim = jSONObject.optString("data").trim();
                                                                bArr = new byte[]{36, -89, 76, -16};
                                                                bArr2 = new byte[8];
                                                                bArr2[0] = 76;
                                                                bArr2[1] = -45;
                                                                bArr2[2] = 56;
                                                                bArr2[3] = -128;
                                                                bArr2[4] = 114;
                                                                bArr2[5] = -49;
                                                                bArr2[6] = -61;
                                                                bArr2[7] = -65;
                                                                if (strTrim.startsWith(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2))) {
                                                                    str3 = strTrim;
                                                                    break;
                                                                }
                                                            } else {
                                                                java.lang.String strC = c(strTrim6);
                                                                if (strC.trim().isEmpty()) {
                                                                    b3 = 100;
                                                                } else {
                                                                    java.lang.StringBuilder sb3 = new java.lang.StringBuilder();
                                                                    byte[] bArr15 = new byte[7];
                                                                    bArr15[0] = 22;
                                                                    bArr15[1] = 77;
                                                                    bArr15[2] = -60;
                                                                    bArr15[b] = -42;
                                                                    bArr15[4] = 1;
                                                                    bArr15[5] = -99;
                                                                    bArr15[6] = -30;
                                                                    byte[] bArr16 = new byte[8];
                                                                    bArr16[0] = 48;
                                                                    bArr16[1] = 57;
                                                                    bArr16[2] = -85;
                                                                    bArr16[3] = -67;
                                                                    b3 = 100;
                                                                    try {
                                                                        bArr16[4] = 100;
                                                                        try {
                                                                            bArr16[5] = -13;
                                                                            bArr16[6] = -33;
                                                                            bArr16[7] = -113;
                                                                            sb3.append(com.github.catvod.spider.merge.p000a.a.a(bArr15, bArr16));
                                                                            sb3.append(strC);
                                                                            string2 = sb3.toString();
                                                                        } catch (java.lang.Exception unused) {
                                                                        }
                                                                    } catch (java.lang.Exception unused2) {
                                                                        i2++;
                                                                        b = 3;
                                                                        b2 = 4;
                                                                        i = 5;
                                                                    }
                                                                }
                                                                strTrim = jSONObject.optString("data").trim();
                                                                bArr = new byte[]{36, -89, 76, -16};
                                                                bArr2 = new byte[8];
                                                                bArr2[0] = 76;
                                                                bArr2[1] = -45;
                                                                bArr2[2] = 56;
                                                                try {
                                                                    bArr2[3] = -128;
                                                                    try {
                                                                        bArr2[4] = 114;
                                                                        try {
                                                                            bArr2[5] = -49;
                                                                            try {
                                                                                bArr2[6] = -61;
                                                                                try {
                                                                                    bArr2[7] = -65;
                                                                                    if (strTrim.startsWith(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2))) {
                                                                                        str3 = strTrim;
                                                                                        break;
                                                                                    }
                                                                                } catch (java.lang.Exception unused3) {
                                                                                    continue;
                                                                                }
                                                                            } catch (java.lang.Exception unused4) {
                                                                            }
                                                                        } catch (java.lang.Exception unused5) {
                                                                        }
                                                                    } catch (java.lang.Exception unused6) {
                                                                    }
                                                                } catch (java.lang.Exception unused7) {
                                                                }
                                                            }
                                                        } else {
                                                            b3 = 100;
                                                            strTrim = jSONObject.optString("data").trim();
                                                            bArr = new byte[]{36, -89, 76, -16};
                                                            bArr2 = new byte[8];
                                                            bArr2[0] = 76;
                                                            bArr2[1] = -45;
                                                            bArr2[2] = 56;
                                                            bArr2[3] = -128;
                                                            bArr2[4] = 114;
                                                            bArr2[5] = -49;
                                                            bArr2[6] = -61;
                                                            bArr2[7] = -65;
                                                            if (strTrim.startsWith(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2))) {
                                                                str3 = strTrim;
                                                                break;
                                                            }
                                                        }
                                                    } catch (java.lang.Exception unused8) {
                                                        b3 = 100;
                                                    }
                                                } else {
                                                    b3 = 100;
                                                    strTrim = jSONObject.optString("data").trim();
                                                    bArr = new byte[]{36, -89, 76, -16};
                                                    bArr2 = new byte[8];
                                                    bArr2[0] = 76;
                                                    bArr2[1] = -45;
                                                    bArr2[2] = 56;
                                                    bArr2[3] = -128;
                                                    bArr2[4] = 114;
                                                    bArr2[5] = -49;
                                                    bArr2[6] = -61;
                                                    bArr2[7] = -65;
                                                    if (strTrim.startsWith(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2))) {
                                                        str3 = strTrim;
                                                        break;
                                                    }
                                                }
                                                i2++;
                                                b = 3;
                                                b2 = 4;
                                                i = 5;
                                            }
                                        } catch (java.lang.Exception unused9) {
                                            b3 = 100;
                                        }
                                    } catch (java.lang.Exception unused10) {
                                        b3 = 100;
                                    }
                                } catch (java.lang.Exception unused11) {
                                }
                            } catch (java.lang.Exception unused12) {
                                b3 = 100;
                            }
                        } catch (java.lang.Exception unused13) {
                            b3 = 100;
                        }
                    } catch (java.lang.Exception unused14) {
                        b3 = 100;
                    }
                } catch (java.lang.Exception unused15) {
                }
                i2++;
                b = 3;
                b2 = 4;
                i = 5;
            }
            com.github.catvod.spider.merge.p002c.f fVarH2 = com.github.catvod.spider.merge.p002c.f.h();
            fVarH2.F(str3);
            fVarH2.b(string);
            return fVarH2.v();
        } catch (java.lang.Exception e2) {
            e2.printStackTrace();
            return com.github.catvod.spider.merge.p002c.f.u("播放链接解析失败，请更换其他源播放");
        }
    }

    public java.lang.String searchContent(java.lang.String str, boolean z) {
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        sb.append("/api.php/app/search/index?wd=");
        sb.append(java.net.URLEncoder.encode(str));
        org.json.JSONArray jSONArrayOptJSONArray = new org.json.JSONObject(a(com.github.catvod.spider.merge.p001b.r.a(new byte[]{-27, 110, 26, -3, 104, 113, -22, -16, -81, 119, 22, -13, 121, 113, -22, -29}, new byte[]{-61, 30, 123, -102, 13, 76, -37, -42}, sb))).optJSONArray("data");
        new java.util.ArrayList();
        return com.github.catvod.spider.merge.p002c.f.y(parseVodList(jSONArrayOptJSONArray));
    }
}
