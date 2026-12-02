package com.github.catvod.spider;

/* JADX INFO: loaded from: /private/tmp/spider-analysis/feimao/classes.dex */
public final class FeimaoPack {
    private FeimaoPack() {
    }

    private static void a(java.io.File file) {
        java.io.File[] fileArrListFiles;
        if (file == null || !file.exists()) {
            return;
        }
        if (file.isDirectory() && (fileArrListFiles = file.listFiles()) != null) {
            for (java.io.File file2 : fileArrListFiles) {
                a(file2);
            }
        }
        file.delete();
    }

    private static void b(java.util.zip.ZipFile zipFile, java.lang.String str, java.io.File file) throws java.io.IOException {
        java.util.Enumeration<? extends java.util.zip.ZipEntry> enumerationEntries = zipFile.entries();
        int i = 0;
        long jMax = 0;
        while (enumerationEntries.hasMoreElements()) {
            java.util.zip.ZipEntry zipEntryNextElement = enumerationEntries.nextElement();
            java.lang.String strReplace = zipEntryNextElement.getName().replace('\\', '/');
            if (str.length() > 0) {
                if (strReplace.startsWith(str)) {
                    strReplace = strReplace.substring(str.length());
                } else {
                    continue;
                }
            }
            if (strReplace.length() == 0) {
                continue;
            } else {
                if (strReplace.startsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-107}, new byte[]{-70, 28, -97, 73, 82, 73, -85, -23})) || strReplace.contains(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-78, 86, -35}, new byte[]{-100, 120, -14, -40, -53, -58, -91, 38})) || strReplace.equals(com.github.catvod.spider.merge.p000a.a.a(new byte[]{45, -55}, new byte[]{3, -25, 0, 36, -119, 59, 109, 8}))) {
                    throw new java.io.IOException(com.github.catvod.spider.merge.p001b.s.c(new byte[]{-28, -59, -70, -105, 74, -58, 72, -62, -94, -67, -102, -11, -61, 115}, new byte[]{13, 88, 36, 113, -7, 83, -96, 117}, new java.lang.StringBuilder(), strReplace));
                }
                if (zipEntryNextElement.isDirectory()) {
                    java.io.File file2 = new java.io.File(file, strReplace);
                    if (!file2.exists() && !file2.mkdirs()) {
                        throw new java.io.IOException(com.github.catvod.spider.merge.p001b.s.c(new byte[]{-31, -34, -90, 47, -79, -98, -95, 101, -100, -84, -67, 115, -27, -112, -22, 8, -70, -36, 60, -23}, new byte[]{7, 73, 6, -55, 2, 11, 68, -19}, new java.lang.StringBuilder(), strReplace));
                    }
                } else {
                    i++;
                    if (i > 2000) {
                        throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{96, 74, -79, -47, 41, -72, 47, -70, 54, 53, -79, -70, 122, -79, 78, -54, 34, 70}, new byte[]{-122, -36, 54, 53, -110, 14, -55, 47}));
                    }
                    jMax += java.lang.Math.max(0L, zipEntryNextElement.getSize());
                    if (jMax > 314572800) {
                        throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{13, 78, 126, -25, 56, -38, 105, 109, 107, 13, 96, -111, 81, -10, 35, 21, 90, 110, 56, -90, 17}, new byte[]{-27, -23, -35, 2, -74, 81, -116, -3}));
                    }
                    java.io.File file3 = new java.io.File(file, strReplace);
                    java.io.File parentFile = file3.getParentFile();
                    if (parentFile != null && !parentFile.exists() && !parentFile.mkdirs()) {
                        throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{120, 58, 111, 45, 86, -107, 115, 89, 5, 72, 116, 113, 2, -101, 56, 52, 35, 56}, new byte[]{-98, -83, -49, -53, -27, 0, -106, -47}));
                    }
                    java.io.BufferedInputStream bufferedInputStream = new java.io.BufferedInputStream(zipFile.getInputStream(zipEntryNextElement));
                    java.io.FileOutputStream fileOutputStream = new java.io.FileOutputStream(file3);
                    try {
                        byte[] bArr = new byte[8192];
                        while (true) {
                            int i2 = bufferedInputStream.read(bArr);
                            if (i2 != -1) {
                                fileOutputStream.write(bArr, 0, i2);
                            } else {
                                try {
                                    break;
                                } catch (java.lang.Exception unused) {
                                }
                            }
                        }
                        bufferedInputStream.close();
                        try {
                            fileOutputStream.close();
                        } catch (java.lang.Exception unused2) {
                        }
                    } catch (java.lang.Throwable th) {
                        try {
                            bufferedInputStream.close();
                        } catch (java.lang.Exception unused3) {
                        }
                        try {
                            fileOutputStream.close();
                            throw th;
                        } catch (java.lang.Exception unused4) {
                            throw th;
                        }
                    }
                }
            }
        }
    }

    private static java.lang.String c(java.util.zip.ZipFile zipFile) throws java.io.IOException {
        java.util.Enumeration<? extends java.util.zip.ZipEntry> enumerationEntries = zipFile.entries();
        java.lang.String str = null;
        while (enumerationEntries.hasMoreElements()) {
            java.lang.String strReplace = enumerationEntries.nextElement().getName().replace('\\', '/');
            if (strReplace.equals(com.github.catvod.spider.merge.p000a.a.a(new byte[]{87, 44, 15, -50, -11, -14, 101, 116, 71, 44, 15}, new byte[]{52, 67, 97, -88, -100, -107, 75, 30}))) {
                return "";
            }
            if (strReplace.endsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-73, 30, 51, -96, 34, 119, 13, -15, -14, 14, 51, -96}, new byte[]{-104, 125, 92, -50, 68, 30, 106, -33}))) {
                java.lang.String strSubstring = strReplace.substring(0, strReplace.length() - com.github.catvod.spider.merge.p000a.a.a(new byte[]{26, 67, 78, 32, 39, -100, -109, -101, 10, 67, 78}, new byte[]{121, 44, 32, 70, 78, -5, -67, -15}).length());
                if (strSubstring.indexOf(47) != strSubstring.lastIndexOf(47)) {
                    continue;
                } else {
                    if (str != null && !str.equals(strSubstring)) {
                        throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{39, -23, -22, 64, 37, -37, -37, -17, 71, -128, -6, 9, 124, -49, -85, -124, 121, -12, -121, 57, 29, -106, -122, -18, 36, -1, -17, 64, 56, -36}, new byte[]{-62, 103, 97, -89, -103, 114, 62, 99}));
                    }
                    str = strSubstring;
                }
            }
        }
        if (str != null) {
            return str;
        }
        throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{87, -23, 110, 40, 17, 43, 111, -102, 55, -128, 89, 117, 72, 50, 27, 54, -47, 8, -117, -87, -60, -27, -92, 124, -63, 8, -117}, new byte[]{-78, 103, -27, -49, -83, -126, -118, 22}));
    }

    private static java.lang.String d(java.lang.String str) {
        if (android.text.TextUtils.isEmpty(str)) {
            return null;
        }
        int iIndexOf = str.indexOf(59);
        if (iIndexOf >= 0) {
            str = str.substring(0, iIndexOf);
        }
        java.lang.String strTrim = str.trim();
        if (strTrim.startsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-83, -56, 81, 35, -97, -98, -62}, new byte[]{-53, -95, 61, 70, -91, -79, -19, 44}))) {
            strTrim = strTrim.substring(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-25, -106, -121, 66, 86, 102, -71}, new byte[]{-127, -1, -21, 39, 108, 73, -106, -79}).length());
        }
        if (!strTrim.startsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-105}, new byte[]{-72, 94, 29, -54, 56, -92, 98, 112})) && strTrim.toLowerCase(java.util.Locale.ROOT).endsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{99, -113, 60, 17}, new byte[]{77, -27, 93, 99, -10, -11, -65, -65}))) {
            return strTrim;
        }
        return null;
    }

    private static java.lang.String e(java.io.InputStream inputStream) throws java.lang.Throwable {
        try {
            try {
                java.security.MessageDigest messageDigest = java.security.MessageDigest.getInstance(com.github.catvod.spider.merge.p000a.a.a(new byte[]{83, -120, 68}, new byte[]{30, -52, 113, -9, 39, -2, 93, -76}));
                byte[] bArr = new byte[8192];
                while (true) {
                    try {
                        int i = inputStream.read(bArr);
                        if (i == -1) {
                            break;
                        }
                        messageDigest.update(bArr, 0, i);
                    } catch (java.lang.Exception e) {
                        e = e;
                        throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{51, 84, 96, 32, 35, 44, 42, 1, -48, -121, -80, -92, 122, 106, 63, 67}, new byte[]{126, 16, 85, 0, -53, -126, -117, -26}), e);
                    }
                }
                java.lang.StringBuilder sb = new java.lang.StringBuilder();
                for (byte b : messageDigest.digest()) {
                    sb.append(java.lang.String.format(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-58, -123, -106, -67}, new byte[]{-29, -75, -92, -59, -109, 74, 13, 25}), java.lang.Byte.valueOf(b)));
                }
                java.lang.String string = sb.toString();
                try {
                    inputStream.close();
                } catch (java.lang.Exception unused) {
                }
                return string;
            } catch (java.lang.Throwable th) {
                th = th;
                try {
                    inputStream.close();
                } catch (java.lang.Exception unused2) {
                }
                throw th;
            }
        } catch (java.lang.Exception e2) {
            e = e2;
        } catch (java.lang.Throwable th2) {
            th = th2;
            inputStream.close();
            throw th;
        }
    }

    private static byte[] f(java.io.InputStream inputStream, long j) {
        try {
            java.io.ByteArrayOutputStream byteArrayOutputStream = new java.io.ByteArrayOutputStream();
            byte[] bArr = new byte[8192];
            long j2 = 0;
            while (true) {
                int i = inputStream.read(bArr);
                if (i == -1) {
                    byte[] byteArray = byteArrayOutputStream.toByteArray();
                    try {
                        inputStream.close();
                    } catch (java.lang.Exception unused) {
                    }
                    return byteArray;
                }
                j2 += (long) i;
                if (j2 > j) {
                    throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-115, 118, -72, -52, -48, -107, 99, -116, -20, 5, -101, -113}, new byte[]{107, -32, 63, 40, 107, 35, -117, 51}));
                }
                byteArrayOutputStream.write(bArr, 0, i);
            }
        } catch (java.lang.Throwable th) {
            try {
                inputStream.close();
            } catch (java.lang.Exception unused2) {
            }
            throw th;
        }
    }

    private static java.lang.String g(java.lang.String str) {
        int iIndexOf;
        if (android.text.TextUtils.isEmpty(str) || (iIndexOf = str.toLowerCase(java.util.Locale.ROOT).indexOf(com.github.catvod.spider.merge.p000a.a.a(new byte[]{107, 33, 39, -61, 15}, new byte[]{80, 76, 67, -10, 52, -102, -106, 35}))) < 0) {
            return null;
        }
        java.lang.String strTrim = h(str.substring(iIndexOf + 5)).trim();
        int iIndexOf2 = strTrim.indexOf(59);
        if (iIndexOf2 >= 0) {
            strTrim = strTrim.substring(0, iIndexOf2).trim();
        }
        if (strTrim.matches(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-117, -99, 63, 96, 69, -106, -126, -99, -3, -21, 79, 34, 23, -119, -103}, new byte[]{-48, -83, 18, 89, 36, -69, -28, -36}))) {
            return strTrim;
        }
        return null;
    }

    private static java.lang.String h(java.lang.String str) {
        return str.replace(com.github.catvod.spider.merge.p000a.a.a(new byte[]{70, -119, -91}, new byte[]{-92, 9, 43, -77, -62, -36, 32, -84}), "").replace(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-67, -97, -72}, new byte[]{95, 31, 55, -49, -26, -27, -23, 105}), "").replace(com.github.catvod.spider.merge.p000a.a.a(new byte[]{85, -39, 41}, new byte[]{-70, 98, -106, 119, -21, 61, 89, -125}), "");
    }

    private static void i(java.io.File file, byte[] bArr) {
        java.io.FileOutputStream fileOutputStream = new java.io.FileOutputStream(file);
        try {
            fileOutputStream.write(bArr);
        } finally {
            try {
                fileOutputStream.close();
            } catch (java.lang.Exception unused) {
            }
        }
    }

    public static java.io.File install(java.io.File file) {
        if (!file.isFile()) {
            throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{43, -91, 102, -116, -103, -64, 23, 71, 75, -49, 85, -26, -64, -60, 106, 46, 82, -125}, new byte[]{-50, 43, -19, 107, 37, 105, -14, -53}));
        }
        java.util.zip.ZipFile zipFile = new java.util.zip.ZipFile(file);
        try {
            java.lang.String strC = c(zipFile);
            java.util.zip.ZipEntry entry = zipFile.getEntry(strC + com.github.catvod.spider.merge.p000a.a.a(new byte[]{-71, 124, 119, -89, 7, -119, -46, -48, -87, 124, 119}, new byte[]{-38, 19, 25, -63, 110, -18, -4, -70}));
            if (entry == null) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{123, 9, 86, -30, 115, -2, 36, 87, 27, 96, 97, -65, 42, -25, 80, -5, -3, -24, -77, 99, -90, 48, -17, -79, -19, -24, -77}, new byte[]{-98, -121, -35, 5, -49, 87, -63, -37}));
            }
            java.lang.String strH = h(new java.lang.String(f(zipFile.getInputStream(entry), 2097152L), com.github.catvod.spider.merge.p000a.a.a(new byte[]{-12, -17, -84, -121, 74}, new byte[]{-95, -69, -22, -86, 114, 91, -44, -89})));
            org.json.JSONObject jSONObject = new org.json.JSONObject(strH);
            java.lang.String strOptString = jSONObject.optString(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-118, -51, -46, 12, -59, 12}, new byte[]{-7, -67, -69, 104, -96, 126, -45, -77}), "");
            java.lang.String strD = d(strOptString);
            if (strD == null) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{104, 73, -85, 17, 55, -68, 113, 123, 120, 73, -85, 87, -71, 65, -37, 49, 120, 86, -84, 19, 59, -87, 127, -11, -77, -85, 35, -17, -15, 61, -61, -67, -18, -70, 117, 87, 52, -70, 45}, new byte[]{11, 38, -59, 119, 94, -37, 95, 17}));
            }
            java.lang.String strG = g(strOptString);
            if (strG == null) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{8, -68, 120, -54, 38, 58, -50, -10, 24, -68, 120, -116, -88, -31, 90, 121, -37, 66, 54, -58, 46, 47, -64, -47, 47, -26}, new byte[]{107, -45, 22, -84, 79, 93, -32, -100}));
            }
            java.util.zip.ZipEntry entry2 = zipFile.getEntry(strC + strD.replace(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-81, 40}, new byte[]{-127, 7, 10, -14, 39, 77, -69, 63}), ""));
            if (entry2 == null) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-103, -6, 127, 95, 21, 60, -123, -32, -7, -109, 72, 2, 76, 37, -15, 76}, new byte[]{124, 116, -12, -72, -87, -107, 96, 108}) + strD);
            }
            java.lang.String strE = e(zipFile.getInputStream(entry2));
            if (!strE.equalsIgnoreCase(strG)) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{121, 4, 23, -1, 82, 120, -55, 84, -9, -35, -24, 59, -89, -68, 20, -13, -89, 95, 69}, new byte[]{19, 101, 101, -33, 31, 60, -4, 116}) + strE);
            }
            java.io.File file2 = new java.io.File(android.os.Environment.getExternalStorageDirectory(), com.github.catvod.spider.merge.p000a.a.a(new byte[]{76, 49, 37, -17, -63, 116, -99, 75, -67, -128, -21, 43}, new byte[]{24, 103, 103, -128, -71, 91, 117, -55}));
            if (!file2.exists() && !file2.mkdirs()) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{94, -11, 121, 65, 111, -1, 43, -127, 35, -121, 98, 29, -4}, new byte[]{-72, 98, -39, -89, -36, 106, -50, 9}) + file2);
            }
            java.io.File file3 = new java.io.File(file2, com.github.catvod.spider.merge.p000a.a.a(new byte[]{-11, -18, -62, -122, 58, 76, 71, 22}, new byte[]{-108, -128, -90, -12, 85, 37, 35, 34}));
            java.io.File file4 = new java.io.File(file2, com.github.catvod.spider.merge.p000a.a.a(new byte[]{-17, 103, 73, -25, -77, 12, 41, 34, -96, 125, 64, -27}, new byte[]{-114, 9, 45, -107, -36, 101, 77, 22}));
            java.io.File file5 = new java.io.File(file2, com.github.catvod.spider.merge.p000a.a.a(new byte[]{120, -105, 91, 31, 76, 40, -125, 122, 55, -106, 83, 9}, new byte[]{25, -7, 63, 109, 35, 65, -25, 78}));
            a(file4);
            a(file5);
            if (!file4.mkdirs()) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{97, -96, 117, 45, -125, 71, 94, -50, 28, -46, 110, 113, -44, 106, 15, -96, 16, -127, 50, 80, -98, 55, 6, -45}, new byte[]{-121, 55, -43, -53, 48, -46, -69, 70}));
            }
            b(zipFile, strC, file4);
            i(new java.io.File(file4, com.github.catvod.spider.merge.p000a.a.a(new byte[]{43, 87, 116, -124, 93, 85, 90, -122, 59, 87, 116}, new byte[]{72, 56, 26, -30, 52, 50, 116, -20})), strH.getBytes(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-38, -92, 9, -13, 97}, new byte[]{-113, -16, 79, -34, 89, 72, -107, 100})));
            java.io.File file6 = new java.io.File(file4, strD.replace(com.github.catvod.spider.merge.p000a.a.a(new byte[]{4, -111}, new byte[]{42, -66, -117, -59, -86, 39, 81, -5}), ""));
            if (!file6.isFile() || !e(new java.io.FileInputStream(file6)).equalsIgnoreCase(strG)) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{106, 123, 33, 125, -121, -84, -83, -124, 12, -4, -24, -7, 123, 7, 5, 80, -73, -4, 102, 32, -124, -61, -16, -108, 106, 91, 54}, new byte[]{-126, -36, -126, -104, 9, 39, 72, 20}));
            }
            if (file3.exists() && !file3.renameTo(file5)) {
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{41, 106, 18, 17, -101, -127, 12, 92, 112, 27, 63, 85, -50, -125, 77, 32, 70, 117, 84, 107, -124}, new byte[]{-49, -3, -78, -9, 40, 20, -22, -57}));
            }
            if (!file4.renameTo(file3)) {
                if (file5.exists()) {
                    file5.renameTo(file3);
                }
                throw new java.io.IOException(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-90, -52, -50, 76, 59, 8, -39, -42, -17, -68, -6, 2, 110, 11, -116, -95, -55, -45, -120, 54, 36}, new byte[]{64, 91, 110, -86, -120, -99, 60, 70}));
            }
            a(file5);
            java.lang.String strTrim = jSONObject.optString(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-33, 104, 43, 55, 43, -9, 95}, new byte[]{-87, 13, 89, 68, 66, -104, 49, -128}), "").trim();
            if (strTrim.length() == 0) {
                strTrim = versionFromName(file.getName());
            }
            if (strTrim.length() == 0) {
                strTrim = java.lang.String.valueOf(file.lastModified());
            }
            try {
                i(new java.io.File(file3, com.github.catvod.spider.merge.p000a.a.a(new byte[]{-21, 109, -61, 125, 105, 102, -86, -61}, new byte[]{-59, 27, -90, 15, 26, 15, -59, -83})), strTrim.getBytes(com.github.catvod.spider.merge.p000a.a.a(new byte[]{95, 115, 77, -40, -53}, new byte[]{10, 39, 11, -11, -13, -99, 64, -61})));
            } catch (java.lang.Exception unused) {
            }
            try {
                zipFile.close();
            } catch (java.lang.Exception unused2) {
            }
            return file3;
        } catch (java.lang.Throwable th) {
            try {
                zipFile.close();
                throw th;
            } catch (java.lang.Exception unused3) {
                throw th;
            }
        }
    }

    public static java.lang.String installedVersion() {
        java.io.File file = new java.io.File(new java.io.File(android.os.Environment.getExternalStorageDirectory(), com.github.catvod.spider.merge.p000a.a.a(new byte[]{89, -118, -49, -80, -58, 96, -44, -125, -88, 59, 1, 116, -111, 46, 82, 101, 127, -77, -28, -69, -118}, new byte[]{13, -36, -115, -33, -66, 79, 60, 1})), com.github.catvod.spider.merge.p000a.a.a(new byte[]{-52, 10, 113, -56, 115, 124, 103, -122}, new byte[]{-30, 124, 20, -70, 0, 21, 8, -24}));
        if (!file.isFile()) {
            return "";
        }
        try {
            return new java.lang.String(f(new java.io.FileInputStream(file), 128L), com.github.catvod.spider.merge.p000a.a.a(new byte[]{4, -28, 27, 95, -62}, new byte[]{81, -80, 93, 114, -6, -1, -65, 11})).trim();
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    public static boolean isPackage(java.lang.String str) {
        if (android.text.TextUtils.isEmpty(str)) {
            return false;
        }
        java.lang.String lowerCase = str.toLowerCase(java.util.Locale.ROOT);
        return lowerCase.startsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-92, 18, 26, -66, 75, -37}, new byte[]{76, -112, -65, 89, -57, 112, -128, -56})) && lowerCase.endsWith(com.github.catvod.spider.merge.p000a.a.a(new byte[]{41, 1, -76, -114}, new byte[]{7, 123, -35, -2, -19, -120, -116, -57}));
    }

    public static java.lang.String versionFromName(java.lang.String str) {
        if (android.text.TextUtils.isEmpty(str)) {
            return "";
        }
        java.util.regex.Matcher matcherA = com.github.catvod.spider.merge.p012n.C0111c.a(new byte[]{-122, 92, -72, -70, -17, -29, -34, 7, -121}, new byte[]{-82, 110, -120, -26, -117, -104, -24, 122}, str);
        return matcherA.find() ? matcherA.group(1) : "";
    }
}
