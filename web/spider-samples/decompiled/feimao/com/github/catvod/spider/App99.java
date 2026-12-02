package com.github.catvod.spider;

/* JADX INFO: loaded from: /private/tmp/spider-analysis/feimao/classes.dex */
public class App99 extends com.github.catvod.crawler.Spider {
    private java.lang.String a = "";
    private java.lang.String b = "";
    private java.lang.String c = "";
    private java.lang.String d = "";
    private java.lang.String e = "";
    private java.util.HashMap f = new java.util.HashMap();

    public App99() {
        new java.util.HashMap();
    }

    private java.lang.String a(java.lang.String str, java.lang.String str2) throws javax.crypto.BadPaddingException, javax.crypto.NoSuchPaddingException, javax.crypto.IllegalBlockSizeException, java.security.NoSuchAlgorithmException, java.security.InvalidKeyException, java.security.InvalidAlgorithmParameterException {
        java.lang.String str3 = android.text.TextUtils.isEmpty(str2) ? this.c : str2;
        byte[] bArrDecode = android.util.Base64.decode(str, 0);
        byte[] bArr = new byte[16];
        int length = bArrDecode.length - 16;
        byte[] bArr2 = new byte[length];
        java.lang.System.arraycopy(bArrDecode, 0, bArr, 0, 16);
        java.lang.System.arraycopy(bArrDecode, 16, bArr2, 0, length);
        javax.crypto.spec.SecretKeySpec secretKeySpec = new javax.crypto.spec.SecretKeySpec(com.github.catvod.spider.merge.p012n.C0109a.a(new byte[]{31, -9, 20, -28, 86}, new byte[]{74, -93, 82, -55, 110, 34, 79, 63}, str3.replace("-", "")), "AES");
        javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(2, secretKeySpec, new javax.crypto.spec.IvParameterSpec(bArr));
        byte[] bArrDoFinal = cipher.doFinal(bArr2);
        try {
            java.util.zip.Inflater inflater = new java.util.zip.Inflater();
            inflater.setInput(bArrDoFinal);
            java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream(bArrDoFinal.length);
            byte[] bArr3 = new byte[1024];
            while (!inflater.finished()) {
                int iInflate = inflater.inflate(bArr3);
                if (iInflate == 0 && !inflater.finished()) {
                    throw new java.util.zip.DataFormatException("Truncated compressed response");
                }
                byteArrayOutputStream.write(bArr3, 0, iInflate);
            }
            byteArrayOutputStream.close();
            return byteArrayOutputStream.toString("UTF-8");
        } catch (java.lang.Exception unused) {
            return new java.lang.String(bArrDoFinal, java.nio.charset.Charset.forName("UTF-8"));
        }
    }

    private java.lang.String b(java.lang.String str) throws javax.crypto.BadPaddingException, javax.crypto.NoSuchPaddingException, javax.crypto.IllegalBlockSizeException, java.security.NoSuchAlgorithmException, java.security.InvalidKeyException {
        java.lang.String str2 = android.text.TextUtils.isEmpty("") ? this.c : "";
        byte[] bArrA = com.github.catvod.spider.merge.p012n.C0109a.a(new byte[]{12, 66, 64, 56, 49}, new byte[]{89, 22, 6, 21, 9, -66, 16, -84}, str);
        javax.crypto.spec.SecretKeySpec secretKeySpec = new javax.crypto.spec.SecretKeySpec(com.github.catvod.spider.merge.p012n.C0109a.a(new byte[]{-11, -19, 87, -10, 63}, new byte[]{-96, -71, 17, -37, 7, -65, -39, -9}, str2.replace("-", "")), "AES");
        javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(1, secretKeySpec);
        byte[] bArrDoFinal = cipher.doFinal(bArrA);
        byte[] iv = cipher.getIV();
        byte[] bArr = new byte[iv.length + bArrDoFinal.length];
        java.lang.System.arraycopy(iv, 0, bArr, 0, iv.length);
        java.lang.System.arraycopy(bArrDoFinal, 0, bArr, iv.length, bArrDoFinal.length);
        return android.util.Base64.encodeToString(bArr, 2);
    }

    private java.util.List<com.github.catvod.spider.merge.p002c.b> c(org.json.JSONArray jSONArray) {
        java.util.ArrayList arrayList = new java.util.ArrayList();
        if (jSONArray != null && jSONArray.length() != 0) {
            for (int i = 0; i < jSONArray.length(); i++) {
                java.lang.String strOptString = jSONArray.optString(i);
                if (!android.text.TextUtils.isEmpty(strOptString)) {
                    arrayList.add(new com.github.catvod.spider.merge.p002c.b(strOptString, strOptString));
                }
            }
        }
        return arrayList;
    }

    private java.util.List<com.github.catvod.spider.merge.p002c.i> d(org.json.JSONArray jSONArray) throws org.json.JSONException {
        java.util.ArrayList arrayList = new java.util.ArrayList();
        for (int i = 0; i < jSONArray.length(); i++) {
            org.json.JSONObject jSONObject = jSONArray.getJSONObject(i);
            com.github.catvod.spider.merge.p002c.i iVar = new com.github.catvod.spider.merge.p002c.i();
            iVar.g(jSONObject.optString("id"));
            iVar.h(jSONObject.optString("name"));
            iVar.i(jSONObject.optString("pic"));
            iVar.l(jSONObject.optString("remarks"));
            iVar.n(jSONObject.optString("year"));
            iVar.e(jSONObject.optString("blurb"));
            iVar.b(jSONObject.optString("class"));
            iVar.d(jSONObject.optString("area"));
            iVar.c(jSONObject.optString("actor"));
            iVar.f(jSONObject.optString("director"));
            arrayList.add(iVar);
        }
        return arrayList;
    }

    private java.lang.String e() {
        byte[] bArr = new byte[16];
        new java.security.SecureRandom().nextBytes(bArr);
        return android.util.Base64.encodeToString(bArr, 2);
    }

    private java.util.Map<java.lang.String, java.lang.String> f(java.lang.String str, java.lang.String str2, java.lang.String str3) {
        java.lang.String string;
        try {
            byte[] bArrDigest = java.security.MessageDigest.getInstance("SHA-256").digest(java.lang.String.format("%s:%s:%s:%s", str3, str2, str, this.b).getBytes(java.nio.charset.Charset.forName("UTF-8")));
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            for (byte b : bArrDigest) {
                java.lang.String hexString = java.lang.Integer.toHexString(b & 255);
                if (hexString.length() == 1) {
                    sb.append('0');
                }
                sb.append(hexString);
            }
            string = sb.toString();
        } catch (java.lang.Exception unused) {
            string = "";
        }
        java.util.HashMap map = new java.util.HashMap();
        map.put("User-Agent", this.d);
        map.put("Accept", "application/json");
        map.put("Content-Type", "application/json");
        map.put("client_type", "android");
        map.put("uuid", this.c);
        map.put("timestamp", str2);
        map.put("sign", string);
        map.put("nonce", str);
        map.put("version", this.e);
        map.put("api_version", "v1");
        return map;
    }

    public static java.lang.String processDetailResult(java.lang.String str) {
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject(str);
            char c = 1;
            int i = 2;
            org.json.JSONArray jSONArrayOptJSONArray = jSONObject.optJSONArray("list");
            if (jSONArrayOptJSONArray != null && jSONArrayOptJSONArray.length() != 0) {
                org.json.JSONObject jSONObject2 = jSONArrayOptJSONArray.getJSONObject(0);
                java.lang.String strOptString = jSONObject2.optString("vod_play_from");
                java.lang.String strOptString2 = jSONObject2.optString("vod_play_url");
                if (!strOptString.isEmpty() && !strOptString2.isEmpty()) {
                    java.lang.String[] strArrSplit = strOptString.split("\\$\\$\\$");
                    java.lang.String[] strArrSplit2 = strOptString2.split("\\$\\$\\$");
                    int iMin = java.lang.Math.min(strArrSplit.length, strArrSplit2.length);
                    if (iMin == 0) {
                        return str;
                    }
                    java.util.ArrayList arrayList = new java.util.ArrayList();
                    java.util.ArrayList arrayList2 = new java.util.ArrayList();
                    java.util.ArrayList arrayList3 = new java.util.ArrayList();
                    java.util.ArrayList arrayList4 = new java.util.ArrayList();
                    int i2 = 0;
                    while (i2 < iMin) {
                        java.lang.String str2 = strArrSplit[i2];
                        byte[] bArr = new byte[i];
                        bArr[0] = -22;
                        bArr[c] = -78;
                        if (str2.contains(com.github.catvod.spider.merge.p000a.a.a(bArr, new byte[]{-34, -7, -36, -14, -92, -94, 9, -117}))) {
                            arrayList.add(strArrSplit[i2]);
                            arrayList2.add(strArrSplit2[i2]);
                        } else if (strArrSplit[i2].contains("蓝光")) {
                            arrayList3.add(strArrSplit[i2]);
                            arrayList4.add(strArrSplit2[i2]);
                        }
                        i2++;
                        c = 1;
                        i = 2;
                    }
                    if (arrayList.size() + arrayList3.size() == iMin) {
                        return str;
                    }
                    arrayList.addAll(arrayList3);
                    arrayList2.addAll(arrayList4);
                    for (int i3 = 0; i3 < iMin; i3++) {
                        if (!strArrSplit[i3].contains("4K") && !strArrSplit[i3].contains("蓝光")) {
                            arrayList.add(strArrSplit[i3]);
                            arrayList2.add(strArrSplit2[i3]);
                        }
                    }
                    java.lang.String strJoin = android.text.TextUtils.join("$$$", arrayList);
                    java.lang.String strJoin2 = android.text.TextUtils.join("$$$", arrayList2);
                    jSONObject2.put("vod_play_from", strJoin);
                    jSONObject2.put("vod_play_url", strJoin2);
                    return jSONObject.toString();
                }
            }
            return str;
        } catch (java.lang.Exception e) {
            e.printStackTrace();
            return str;
        }
    }

    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) throws org.json.JSONException, javax.crypto.BadPaddingException, javax.crypto.NoSuchPaddingException, javax.crypto.IllegalBlockSizeException, java.security.NoSuchAlgorithmException, java.security.InvalidKeyException {
        java.lang.String strE = e();
        java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
        if (map != null && map.containsKey("class")) {
            map.get("class");
        }
        if (map != null && map.containsKey("area")) {
            map.get("area");
        }
        if (map != null && map.containsKey("lang")) {
            map.get("lang");
        }
        if (map != null && map.containsKey("year")) {
            map.get("year");
        }
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("kw", "");
        jSONObject.put("page", str2);
        jSONObject.put("limit", 21);
        jSONObject.put("pid", str);
        jSONObject.put("orderBy", "time");
        jSONObject.put("isCategory", 1);
        jSONObject.put("token", this.b);
        jSONObject.put("timestamp", strValueOf);
        jSONObject.put("nonce", strE);
        java.lang.String strB = b(jSONObject.toString());
        java.lang.String strA = com.github.catvod.spider.merge.p011m.c.g(com.github.catvod.spider.merge.p013o.b.a(this.a, "/vod/search"), strB, f(strE, strValueOf, strB)).a();
        if (!android.text.TextUtils.isEmpty(strA)) {
            org.json.JSONObject jSONObject2 = new org.json.JSONObject(a(strA, this.c));
            if (jSONObject2.has("data")) {
                java.util.List<com.github.catvod.spider.merge.p002c.i> listD = d(jSONObject2.getJSONArray("data"));
                int iOptInt = jSONObject2.optInt("page_count", 1);
                com.github.catvod.spider.merge.p002c.f fVar = new com.github.catvod.spider.merge.p002c.f();
                fVar.q(java.lang.Integer.parseInt(str2), iOptInt, 0, 0);
                fVar.I(listD);
                return fVar.toString();
            }
        }
        return com.github.catvod.spider.merge.p002c.f.y(new java.util.ArrayList());
    }

    public java.lang.String detailContent(java.util.List<java.lang.String> list) {
        char c = 3;
        int i = 8;
        java.lang.String strA = "\\D+";
        char c2 = 0;
        java.lang.String strA2 = "1";
        com.github.catvod.spider.merge.p002c.i iVar = new com.github.catvod.spider.merge.p002c.i();
        try {
            java.util.HashMap map = new java.util.HashMap();
            int i2 = 4;
            if (this.f.containsKey("player")) {
                org.json.JSONObject jSONObject = (org.json.JSONObject) this.f.get("player");
                java.util.Iterator<java.lang.String> itKeys = jSONObject.keys();
                while (itKeys.hasNext()) {
                    org.json.JSONObject jSONObject2 = jSONObject.getJSONObject(itKeys.next());
                    byte[] bArr = new byte[i2];
                    bArr[0] = 110;
                    bArr[1] = -18;
                    bArr[2] = -84;
                    bArr[c] = -11;
                    byte[] bArr2 = new byte[i];
                    bArr2[0] = 13;
                    bArr2[1] = -127;
                    bArr2[2] = -56;
                    bArr2[c] = -112;
                    bArr2[4] = -25;
                    bArr2[5] = -33;
                    bArr2[6] = 46;
                    bArr2[7] = -128;
                    java.lang.String strTrim = jSONObject2.optString(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2)).trim();
                    byte[] bArr3 = new byte[4];
                    bArr3[0] = 31;
                    bArr3[1] = 67;
                    bArr3[2] = -72;
                    bArr3[c] = 17;
                    map.put(strTrim, jSONObject2.optString(com.github.catvod.spider.merge.p000a.a.a(bArr3, new byte[]{113, 34, -43, 116, 14, -89, -10, -108})).trim());
                    c = 3;
                    i = 8;
                    i2 = 4;
                }
            }
            java.lang.String strE = e();
            java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
            org.json.JSONObject jSONObject3 = new org.json.JSONObject();
            jSONObject3.put("id", list.get(0));
            jSONObject3.put("eps", "1");
            jSONObject3.put("v", "2.0.0");
            jSONObject3.put("pl", 1);
            jSONObject3.put("token", this.b);
            jSONObject3.put("timestamp", strValueOf);
            jSONObject3.put("nonce", strE);
            java.lang.String strB = b(jSONObject3.toString());
            org.json.JSONObject jSONObject4 = new org.json.JSONObject(a(com.github.catvod.spider.merge.p011m.c.g(this.a + "/vod/detail", strB, f(strE, strValueOf, strB)).a(), this.c));
            if (jSONObject4.has("data")) {
                org.json.JSONObject jSONObject5 = jSONObject4.getJSONObject("data");
                iVar.g(jSONObject5.optString("id"));
                iVar.h(jSONObject5.optString("name"));
                iVar.i(jSONObject5.optString("pic"));
                iVar.l(jSONObject5.optString("remarks"));
                iVar.n(jSONObject5.optString("year"));
                iVar.d(jSONObject5.optString("area"));
                iVar.c(jSONObject5.optString("actor"));
                iVar.f(jSONObject5.optString("director"));
                iVar.e(jSONObject5.optString("content"));
                iVar.b(jSONObject5.optString("class"));
                java.lang.String strOptString = jSONObject5.optString("name");
                java.lang.String[] strArrSplit = jSONObject5.optString("play_from").split("\\$\\$\\$");
                java.lang.String[] strArrSplit2 = jSONObject5.optString("play_url").split("\\$\\$\\$");
                java.lang.StringBuilder sb = new java.lang.StringBuilder();
                java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
                for (java.lang.String str : strArrSplit) {
                    java.lang.String str2 = (java.lang.String) map.get(str);
                    if (str2 != null) {
                        sb.append(str2);
                    } else {
                        sb.append(str);
                    }
                    sb.append("$$$");
                }
                if (sb.length() > 0) {
                    sb.delete(sb.length() - 3, sb.length());
                }
                int i3 = 0;
                while (i3 < strArrSplit2.length) {
                    java.lang.String str3 = i3 < strArrSplit.length ? strArrSplit[i3] : "";
                    java.lang.String str4 = strArrSplit2[i3];
                    byte[] bArr4 = new byte[1];
                    bArr4[c2] = -5;
                    byte[] bArr5 = new byte[8];
                    bArr5[c2] = -40;
                    bArr5[1] = 11;
                    bArr5[2] = 6;
                    bArr5[3] = 60;
                    bArr5[4] = 42;
                    bArr5[5] = 127;
                    bArr5[6] = -81;
                    bArr5[7] = 33;
                    java.lang.String[] strArrSplit3 = str4.split(com.github.catvod.spider.merge.p000a.a.a(bArr4, bArr5));
                    java.lang.StringBuilder sb3 = new java.lang.StringBuilder();
                    int i4 = 0;
                    while (i4 < strArrSplit3.length) {
                        java.lang.String[] strArr = strArrSplit2;
                        java.lang.String str5 = strA2;
                        java.lang.String[] strArrSplit4 = strArrSplit3[i4].split("\\$");
                        java.lang.String str6 = strArrSplit4[0];
                        java.lang.StringBuilder sb4 = new java.lang.StringBuilder();
                        sb4.append(str6);
                        java.lang.String[] strArr2 = strArrSplit3;
                        java.lang.String[] strArr3 = strArrSplit;
                        sb4.append("$");
                        sb4.append(strArrSplit4[1]);
                        sb4.append("@");
                        sb4.append(str3);
                        sb4.append("@");
                        sb4.append(strOptString);
                        sb4.append("@");
                        sb4.append(str6.replaceAll(strA, "").isEmpty() ? str5 : str6.replaceAll(strA, ""));
                        java.lang.String string = sb4.toString();
                        if (sb3.length() > 0) {
                            sb3.append("#");
                        }
                        sb3.append(string);
                        i4++;
                        strArrSplit2 = strArr;
                        strA2 = str5;
                        strArrSplit3 = strArr2;
                        strArrSplit = strArr3;
                    }
                    java.lang.String[] strArr4 = strArrSplit2;
                    java.lang.String str7 = strA2;
                    java.lang.String[] strArr5 = strArrSplit;
                    if (sb2.length() > 0 && sb3.length() > 0) {
                        sb2.append("$$$");
                    }
                    sb2.append((java.lang.CharSequence) sb3);
                    i3++;
                    strArrSplit2 = strArr4;
                    strA2 = str7;
                    strArrSplit = strArr5;
                    c2 = 0;
                }
                iVar.j(sb.toString());
                iVar.k(sb2.toString());
            }
        } catch (java.lang.Exception e) {
            e.printStackTrace();
        }
        return processDetailResult(com.github.catvod.spider.merge.p002c.f.w(iVar));
    }

    public java.lang.String homeContent(boolean z) {
        char c = 5;
        java.lang.String strA = "class";
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        java.util.ArrayList arrayList = new java.util.ArrayList();
        try {
            byte b = 1;
            int i = 2;
            char c2 = 3;
            int i2 = 4;
            if (this.f.containsKey("categories")) {
                org.json.JSONArray jSONArray = (org.json.JSONArray) this.f.get("categories");
                int i3 = 0;
                while (i3 < jSONArray.length()) {
                    org.json.JSONObject jSONObject = jSONArray.getJSONObject(i3);
                    byte[] bArr = new byte[i];
                    bArr[0] = -116;
                    bArr[b] = -40;
                    byte[] bArr2 = new byte[8];
                    bArr2[0] = -27;
                    bArr2[b] = -68;
                    bArr2[i] = -62;
                    bArr2[c2] = -16;
                    bArr2[i2] = -81;
                    bArr2[c] = 77;
                    bArr2[6] = -31;
                    bArr2[7] = 101;
                    java.lang.String strOptString = jSONObject.optString(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2));
                    byte[] bArr3 = new byte[i2];
                    bArr3[0] = 49;
                    bArr3[b] = -90;
                    bArr3[i] = -28;
                    bArr3[c2] = 21;
                    byte[] bArr4 = new byte[8];
                    bArr4[0] = 95;
                    bArr4[b] = -57;
                    bArr4[i] = -119;
                    bArr4[c2] = 112;
                    bArr4[4] = 6;
                    bArr4[5] = -106;
                    bArr4[6] = 114;
                    bArr4[7] = 95;
                    arrayList.add(new com.github.catvod.spider.merge.p002c.a(strOptString, jSONObject.optString(com.github.catvod.spider.merge.p000a.a.a(bArr3, bArr4))));
                    java.util.ArrayList arrayList2 = new java.util.ArrayList();
                    byte[] bArr5 = new byte[11];
                    bArr5[0] = -29;
                    bArr5[b] = 8;
                    bArr5[i] = -86;
                    bArr5[c2] = -17;
                    bArr5[4] = 5;
                    bArr5[5] = 26;
                    bArr5[6] = -36;
                    bArr5[7] = -68;
                    bArr5[8] = -14;
                    bArr5[9] = 31;
                    bArr5[10] = -66;
                    byte[] bArr6 = new byte[8];
                    bArr6[0] = -105;
                    bArr6[b] = 113;
                    bArr6[i] = -38;
                    bArr6[c2] = -118;
                    bArr6[4] = 90;
                    bArr6[5] = 127;
                    bArr6[6] = -92;
                    bArr6[7] = -56;
                    org.json.JSONObject jSONObjectOptJSONObject = jSONObject.optJSONObject(com.github.catvod.spider.merge.p000a.a.a(bArr5, bArr6));
                    if (jSONObjectOptJSONObject != null) {
                        byte[] bArr7 = new byte[6];
                        bArr7[0] = -113;
                        bArr7[b] = -96;
                        bArr7[i] = -124;
                        bArr7[c2] = 12;
                        bArr7[4] = -38;
                        bArr7[5] = -22;
                        byte[] bArr8 = new byte[8];
                        bArr8[0] = 104;
                        bArr8[b] = 17;
                        bArr8[i] = 63;
                        bArr8[3] = -23;
                        bArr8[4] = 68;
                        bArr8[5] = 97;
                        bArr8[6] = -66;
                        bArr8[7] = 101;
                        arrayList2.add(new com.github.catvod.spider.merge.p002c.c(strA, com.github.catvod.spider.merge.p000a.a.a(bArr7, bArr8), c(jSONObjectOptJSONObject.optJSONArray(strA))));
                        byte[] bArr9 = new byte[4];
                        bArr9[0] = -43;
                        bArr9[b] = -71;
                        bArr9[i] = 97;
                        bArr9[3] = 43;
                        byte[] bArr10 = new byte[8];
                        bArr10[0] = -76;
                        bArr10[b] = -53;
                        bArr10[i] = 4;
                        bArr10[3] = 74;
                        bArr10[4] = 43;
                        bArr10[5] = 59;
                        bArr10[6] = 86;
                        bArr10[7] = -93;
                        java.lang.String strA2 = com.github.catvod.spider.merge.p000a.a.a(bArr9, bArr10);
                        byte[] bArr11 = new byte[6];
                        bArr11[0] = -116;
                        bArr11[b] = -75;
                        bArr11[2] = 30;
                        bArr11[3] = -28;
                        bArr11[4] = 24;
                        bArr11[5] = -123;
                        byte[] bArr12 = new byte[8];
                        bArr12[0] = 105;
                        bArr12[b] = 41;
                        bArr12[2] = -82;
                        bArr12[3] = b;
                        bArr12[4] = -108;
                        bArr12[5] = 63;
                        bArr12[6] = 19;
                        bArr12[7] = -72;
                        arrayList2.add(new com.github.catvod.spider.merge.p002c.c(strA2, com.github.catvod.spider.merge.p000a.a.a(bArr11, bArr12), c(jSONObjectOptJSONObject.optJSONArray("areas"))));
                        arrayList2.add(new com.github.catvod.spider.merge.p002c.c("lang", "语言", c(jSONObjectOptJSONObject.optJSONArray("lang"))));
                        arrayList2.add(new com.github.catvod.spider.merge.p002c.c("year", "年份", c(jSONObjectOptJSONObject.optJSONArray("years"))));
                    }
                    linkedHashMap.put(strOptString, arrayList2);
                    i3++;
                    c = 5;
                    b = 1;
                    i = 2;
                    i2 = 4;
                    c2 = 3;
                }
            }
            java.lang.String strE = e();
            java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
            org.json.JSONObject jSONObject2 = new org.json.JSONObject();
            jSONObject2.put("kw", "");
            jSONObject2.put("page", "1");
            jSONObject2.put("limit", 21);
            jSONObject2.put("pid", "1");
            jSONObject2.put("orderBy", "time");
            jSONObject2.put("isCategory", 1);
            jSONObject2.put("token", "");
            jSONObject2.put("timestamp", strValueOf);
            jSONObject2.put("nonce", strE);
            java.lang.String strB = b(jSONObject2.toString());
            org.json.JSONObject jSONObject3 = new org.json.JSONObject(a(com.github.catvod.spider.merge.p011m.c.g(this.a + "/vod/search", strB, f(strE, strValueOf, strB)).a(), this.c));
            if (jSONObject3.has("data")) {
                return com.github.catvod.spider.merge.p002c.f.B(arrayList, d(jSONObject3.getJSONArray("data")), linkedHashMap);
            }
        } catch (java.lang.Exception unused) {
        }
        return com.github.catvod.spider.merge.p002c.f.A(arrayList, new java.util.ArrayList());
    }

    public void init(android.content.Context context, java.lang.String str) {
        if (android.text.TextUtils.isEmpty(str)) {
            return;
        }
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject(str);
            java.lang.String strOptString = jSONObject.optString("host");
            java.lang.String strOptString2 = jSONObject.optString("name");
            java.lang.String strOptString3 = jSONObject.optString("buildSignature");
            java.lang.String strOptString4 = jSONObject.optString("buildNumber");
            java.lang.String strOptString5 = jSONObject.optString("versionName");
            java.lang.String strOptString6 = jSONObject.optString("package");
            if (!android.text.TextUtils.isEmpty(strOptString) && !android.text.TextUtils.isEmpty(strOptString2) && !android.text.TextUtils.isEmpty(strOptString3) && !android.text.TextUtils.isEmpty(strOptString4) && !android.text.TextUtils.isEmpty(strOptString5) && !android.text.TextUtils.isEmpty(strOptString6)) {
                this.a = strOptString;
                this.c = jSONObject.optString("uuid", java.util.UUID.randomUUID().toString());
                this.d = jSONObject.optString("ua", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36");
                this.e = jSONObject.optString("version", strOptString5);
                java.lang.String strOptString7 = jSONObject.optString("LoginPath", "/app/userInfo");
                java.lang.String strE = e();
                java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
                org.json.JSONObject jSONObject2 = new org.json.JSONObject();
                jSONObject2.put("v", strOptString5);
                jSONObject2.put("n", strOptString2);
                jSONObject2.put("s", strOptString3);
                jSONObject2.put("pl", "1");
                jSONObject2.put("apiVersion", "v2");
                jSONObject2.put("token", "");
                jSONObject2.put("timestamp", strValueOf);
                jSONObject2.put("nonce", strE);
                java.lang.String strB = b(jSONObject2.toString());
                java.lang.String strA = com.github.catvod.spider.merge.p011m.c.g(this.a + "/app/systemInit", strB, f(strE, strValueOf, strB)).a();
                if (!android.text.TextUtils.isEmpty(strA)) {
                    java.lang.String strA2 = a(strA, this.c);
                    if (!android.text.TextUtils.isEmpty(strA2)) {
                        org.json.JSONObject jSONObject3 = new org.json.JSONObject(strA2);
                        if (jSONObject3.has("player")) {
                            this.f.put("player", jSONObject3.getJSONObject("player"));
                        }
                        if (jSONObject3.has("parser_api")) {
                            this.f.put("parses", jSONObject3.getJSONArray("parser_api"));
                        }
                        if (jSONObject3.has("categorys")) {
                            org.json.JSONObject jSONObject4 = jSONObject3.getJSONObject("categorys");
                            if (jSONObject4.has("data")) {
                                this.f.put("categories", jSONObject4.getJSONArray("data"));
                            }
                        }
                    }
                }
                if (!android.text.TextUtils.isEmpty(this.b)) {
                    return;
                }
                long jCurrentTimeMillis = java.lang.System.currentTimeMillis();
                java.lang.String string = java.util.UUID.randomUUID().toString();
                java.lang.String strE2 = e();
                java.lang.String strValueOf2 = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
                org.json.JSONObject jSONObject5 = new org.json.JSONObject();
                byte[] bArr = {51, -114};
                byte[] bArr2 = new byte[8];
                bArr2[0] = 92;
                bArr2[1] = -3;
                bArr2[2] = 127;
                bArr2[3] = 19;
                bArr2[4] = -89;
                bArr2[5] = 29;
                bArr2[6] = -34;
                try {
                    bArr2[7] = -76;
                    jSONObject5.put(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2), "android");
                    jSONObject5.put("name", "xiaomi");
                    jSONObject5.put("version", "15");
                    jSONObject5.put("sdkInt", 32);
                    jSONObject5.put("device", "xiaomi");
                    jSONObject5.put("brand", "xiaomi");
                    jSONObject5.put("manufacturer", "xiaomi");
                    jSONObject5.put("product", "b0q");
                    jSONObject5.put("hardware", "xiaomi");
                    jSONObject5.put("isPhysicalDevice", true);
                    jSONObject5.put("androidId", "V417IR");
                    jSONObject5.put("bootloader", "unknown");
                    jSONObject5.put("display", "V417IR release-keys");
                    jSONObject5.put("host", "a11-gz01-test");
                    jSONObject5.put("tags", "release-keys");
                    jSONObject5.put("type", "user");
                    jSONObject5.put("finger", "xiaomi/b0q/b0q:15/V619IR/613:user/release-keys");
                    org.json.JSONObject jSONObject6 = new org.json.JSONObject();
                    jSONObject6.put("version", strOptString5);
                    jSONObject6.put("name", strOptString2);
                    jSONObject6.put("package", strOptString6);
                    jSONObject6.put("buildNumber", strOptString4);
                    jSONObject6.put("buildSignature", strOptString3);
                    jSONObject6.put("install", jCurrentTimeMillis);
                    jSONObject6.put("update", jCurrentTimeMillis);
                    jSONObject5.put("app", jSONObject6);
                    jSONObject5.put("did", string);
                    jSONObject5.put("apiVersion", "v2");
                    jSONObject5.put("channel", "");
                    jSONObject5.put("token", "");
                    jSONObject5.put("timestamp", strValueOf2);
                    jSONObject5.put("nonce", strE2);
                    try {
                        java.lang.String strB2 = b(jSONObject5.toString());
                        java.lang.String strA3 = com.github.catvod.spider.merge.p011m.c.g(this.a + strOptString7, strB2, f(strE2, strValueOf2, strB2)).a();
                        if (android.text.TextUtils.isEmpty(strA3)) {
                            return;
                        }
                        java.lang.String strA4 = a(strA3, this.c);
                        if (android.text.TextUtils.isEmpty(strA4)) {
                            return;
                        }
                        org.json.JSONObject jSONObject7 = new org.json.JSONObject(strA4);
                        if (jSONObject7.has("userInfo")) {
                            org.json.JSONObject jSONObject8 = jSONObject7.getJSONObject("userInfo");
                            if (jSONObject8.has("user_token")) {
                                this.b = jSONObject8.optString("user_token");
                                return;
                            }
                            return;
                        }
                        return;
                    } catch (java.lang.Exception e) {
                        e = e;
                    }
                } catch (java.lang.Exception e2) {
                    e = e2;
                }
                e.printStackTrace();
            }
        } catch (java.lang.Exception e3) {
            e = e3;
        }
    }

    /* JADX WARN: Code duplicated, block: B:23:0x0338 A[Catch: Exception -> 0x07ac, TryCatch #0 {Exception -> 0x07ac, blocks: (B:3:0x0005, B:5:0x0055, B:7:0x00d4, B:9:0x0118, B:11:0x01c6, B:13:0x0206, B:16:0x02e0, B:18:0x02e6, B:20:0x02f0, B:31:0x0662, B:23:0x0338, B:26:0x05bc, B:28:0x0615, B:33:0x066f, B:35:0x0675, B:37:0x078b), top: B:41:0x0005 }] */
    /* JADX WARN: Code duplicated, block: B:25:0x05ba  */
    /* JADX WARN: Code duplicated, block: B:26:0x05bc A[Catch: Exception -> 0x07ac, TryCatch #0 {Exception -> 0x07ac, blocks: (B:3:0x0005, B:5:0x0055, B:7:0x00d4, B:9:0x0118, B:11:0x01c6, B:13:0x0206, B:16:0x02e0, B:18:0x02e6, B:20:0x02f0, B:31:0x0662, B:23:0x0338, B:26:0x05bc, B:28:0x0615, B:33:0x066f, B:35:0x0675, B:37:0x078b), top: B:41:0x0005 }] */
    /* JADX WARN: Instruction removed from duplicated block: B:23:0x0338, please report this as an issue */
    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) {
        java.lang.String strA;
        java.lang.String strOptString;
        int i = 8;
        char c = 1;
        try {
            char c2 = 0;
            int i2 = 2;
            char c3 = 3;
            java.lang.String[] strArrSplit = str2.split("@", -1);
            if (strArrSplit.length < 4) {
                return com.github.catvod.spider.merge.p013o.b.h("播放参数不完整");
            }
            java.lang.String str3 = strArrSplit[0];
            org.json.JSONObject jSONObject = (org.json.JSONObject) this.f.get("player");
            if (jSONObject == null) {
                return com.github.catvod.spider.merge.p013o.b.h("播放器配置尚未加载");
            }
            org.json.JSONObject jSONObject2 = jSONObject.getJSONObject(strArrSplit[1]);
            if (jSONObject2.optInt("type") != 0) {
                org.json.JSONArray jSONArray = (org.json.JSONArray) this.f.get("parses");
                java.lang.String strOptString2 = jSONObject2.optString("parseUrl");
                java.util.HashSet hashSet = new java.util.HashSet(java.util.Arrays.asList(strOptString2.split(",")));
                if (jSONArray == null) {
                    str3 = "";
                    break;
                }
                int i3 = 0;
                while (true) {
                    if (i3 >= jSONArray.length()) {
                        str3 = "";
                        break;
                    }
                    org.json.JSONObject jSONObject3 = jSONArray.getJSONObject(i3);
                    if (!android.text.TextUtils.isEmpty(strOptString2)) {
                        byte[] bArr = new byte[i2];
                        bArr[c2] = -82;
                        bArr[c] = 10;
                        byte[] bArr2 = new byte[i];
                        bArr2[c2] = -57;
                        bArr2[c] = 110;
                        bArr2[i2] = -29;
                        bArr2[c3] = -46;
                        bArr2[4] = 62;
                        bArr2[5] = -96;
                        bArr2[6] = -50;
                        bArr2[7] = 33;
                        if (hashSet.contains(java.lang.String.valueOf(jSONObject3.optInt(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2))))) {
                            java.lang.String strE = e();
                            java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
                            org.json.JSONObject jSONObject4 = new org.json.JSONObject();
                            byte[] bArr3 = new byte[i2];
                            bArr3[c2] = 38;
                            bArr3[c] = 97;
                            byte[] bArr4 = new byte[8];
                            bArr4[c2] = 79;
                            bArr4[1] = 5;
                            bArr4[2] = -64;
                            bArr4[3] = 34;
                            bArr4[4] = -23;
                            bArr4[5] = -75;
                            bArr4[6] = -71;
                            bArr4[7] = 7;
                            java.lang.String strA2 = com.github.catvod.spider.merge.p000a.a.a(bArr3, bArr4);
                            byte[] bArr5 = new byte[2];
                            bArr5[c2] = -21;
                            bArr5[1] = -88;
                            java.lang.String strB = b(jSONObject4.put(strA2, jSONObject3.getInt(com.github.catvod.spider.merge.p000a.a.a(bArr5, new byte[]{-126, -52, 39, 115, 80, 22, 107, 112}))).put("url", str3).put("token", this.b).put("timestamp", strValueOf).put("nonce", strE).toString());
                            strA = com.github.catvod.spider.merge.p011m.c.g(this.a + "/app/vodParser", strB, f(strE, strValueOf, strB)).a();
                            if (android.text.TextUtils.isEmpty(strA)) {
                                strOptString = new org.json.JSONObject(a(strA, this.c)).optString("data");
                                if (!android.text.TextUtils.isEmpty(strOptString) && strOptString.startsWith("http")) {
                                    str3 = strOptString;
                                    break;
                                }
                            }
                        }
                    } else {
                        java.lang.String strE2 = e();
                        java.lang.String strValueOf2 = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
                        org.json.JSONObject jSONObject5 = new org.json.JSONObject();
                        byte[] bArr6 = new byte[i2];
                        bArr6[c2] = 38;
                        bArr6[c] = 97;
                        byte[] bArr7 = new byte[8];
                        bArr7[c2] = 79;
                        bArr7[1] = 5;
                        bArr7[2] = -64;
                        bArr7[3] = 34;
                        bArr7[4] = -23;
                        bArr7[5] = -75;
                        bArr7[6] = -71;
                        bArr7[7] = 7;
                        java.lang.String strA3 = com.github.catvod.spider.merge.p000a.a.a(bArr6, bArr7);
                        byte[] bArr8 = new byte[2];
                        bArr8[c2] = -21;
                        bArr8[1] = -88;
                        java.lang.String strB2 = b(jSONObject5.put(strA3, jSONObject3.getInt(com.github.catvod.spider.merge.p000a.a.a(bArr8, new byte[]{-126, -52, 39, 115, 80, 22, 107, 112}))).put("url", str3).put("token", this.b).put("timestamp", strValueOf2).put("nonce", strE2).toString());
                        strA = com.github.catvod.spider.merge.p011m.c.g(this.a + "/app/vodParser", strB2, f(strE2, strValueOf2, strB2)).a();
                        if (android.text.TextUtils.isEmpty(strA)) {
                            strOptString = new org.json.JSONObject(a(strA, this.c)).optString("data");
                            if (!android.text.TextUtils.isEmpty(strOptString)) {
                                continue;
                            }
                        }
                    }
                    i3++;
                    i = 8;
                    c = 1;
                    c2 = 0;
                    i2 = 2;
                    c3 = 3;
                }
            }
            if (android.text.TextUtils.isEmpty(str3)) {
                return com.github.catvod.spider.merge.p013o.b.h("当前线路解析失败，请切换线路");
            }
            com.github.catvod.spider.merge.p002c.f fVarH = com.github.catvod.spider.merge.p002c.f.h();
            fVarH.F(str3);
            fVarH.b(com.github.catvod.spider.merge.p013o.b.b(strArrSplit[2].trim(), strArrSplit[3].trim()));
            return fVarH.toString();
        } catch (java.lang.Exception unused) {
            return com.github.catvod.spider.merge.p013o.b.h("播放链接解析失败,请更换其他源播放");
        }
    }

    public java.lang.String searchContent(java.lang.String str, boolean z) throws org.json.JSONException, javax.crypto.BadPaddingException, javax.crypto.NoSuchPaddingException, javax.crypto.IllegalBlockSizeException, java.security.NoSuchAlgorithmException, java.security.InvalidKeyException {
        java.util.List<com.github.catvod.spider.merge.p002c.i> listD;
        java.lang.String strE = e();
        java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("kw", str);
        jSONObject.put("page", 1);
        jSONObject.put("limit", 21);
        jSONObject.put("orderBy", "vod_hits_month");
        jSONObject.put("sort", "desc");
        jSONObject.put("token", this.b);
        jSONObject.put("timestamp", strValueOf);
        jSONObject.put("nonce", strE);
        java.lang.String strB = b(jSONObject.toString());
        java.lang.String strA = com.github.catvod.spider.merge.p011m.c.g(com.github.catvod.spider.merge.p013o.b.a(this.a, "/vod/search"), strB, f(strE, strValueOf, strB)).a();
        if (android.text.TextUtils.isEmpty(strA)) {
            listD = new java.util.ArrayList<>();
        } else {
            org.json.JSONObject jSONObject2 = new org.json.JSONObject(a(strA, this.c));
            listD = jSONObject2.has("data") ? d(jSONObject2.getJSONArray("data")) : new java.util.ArrayList<>();
        }
        return com.github.catvod.spider.merge.p002c.f.y(listD);
    }
}
