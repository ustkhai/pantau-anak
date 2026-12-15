#!/usr/bin/env bash
set -euo pipefail

export PATH="/data/user/0/com.agy/files/usr/lib/jvm/java-17-openjdk/bin:/data/user/0/com.agy/files/usr/bin:$PATH"
export HOME="/data/user/0/com.agy/files"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ANDROID_JAR="/data/user/0/com.agy/files/android-sdk/android-34/android.jar"
BUILD_DIR="$SCRIPT_DIR/build"
GEN_DIR="$BUILD_DIR/gen"
OBJ_DIR="$BUILD_DIR/obj"
DEX_DIR="$BUILD_DIR/dex"
RES_ZIP="$BUILD_DIR/res.zip"
RAW_APK="$BUILD_DIR/PantauAnak-raw.apk"
ALIGNED_APK="$BUILD_DIR/PantauAnak-aligned.apk"
SIGNED_APK="$BUILD_DIR/PantauAnak.apk"
KEYSTORE="$BUILD_DIR/pantau-debug.jks"

rm -rf "$GEN_DIR" "$OBJ_DIR" "$DEX_DIR" "$RES_ZIP" "$RAW_APK" "$ALIGNED_APK" "$SIGNED_APK" "$SIGNED_APK.idsig"
mkdir -p "$GEN_DIR" "$OBJ_DIR" "$DEX_DIR"

echo "1/5 Compiling Android resources with aapt2..."
aapt2 compile --dir "$SCRIPT_DIR/res" -o "$RES_ZIP"

echo "2/5 Linking resources & generating R.java..."
aapt2 link \
  -I "$ANDROID_JAR" \
  --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
  --java "$GEN_DIR" \
  --min-sdk-version 26 \
  --target-sdk-version 34 \
  -o "$RAW_APK" \
  "$RES_ZIP"

echo "3/5 Compiling Java sources with javac (Java 11 bytecode)..."
JAVA_FILES=$(find "$SCRIPT_DIR/src" "$GEN_DIR" -name "*.java")
javac \
  --release 11 \
  -classpath "$ANDROID_JAR" \
  -d "$OBJ_DIR" \
  $JAVA_FILES

echo "4/5 Converting bytecode to Dalvik DEX with d8..."
CLASS_FILES=$(find "$OBJ_DIR" -name "*.class")
d8 \
  --min-api 26 \
  --lib "$ANDROID_JAR" \
  --output "$DEX_DIR" \
  $CLASS_FILES

echo "5/5 Packaging, 4-byte aligning (Android 11+ requirement), & signing APK..."
python3 - "$RAW_APK" "$DEX_DIR/classes.dex" "$ALIGNED_APK" << 'PY'
import sys, struct, zipfile

raw_apk, dex_path, out_apk = sys.argv[1], sys.argv[2], sys.argv[3]

with zipfile.ZipFile(raw_apk, 'r') as zin, zipfile.ZipFile(out_apk, 'w') as zout:
    entries = []
    for info in zin.infolist():
        data = zin.read(info.filename)
        ctype = zipfile.ZIP_STORED if info.filename == 'resources.arsc' else info.compress_type
        entries.append((info.filename, data, ctype))
    with open(dex_path, 'rb') as f:
        entries.append(('classes.dex', f.read(), zipfile.ZIP_DEFLATED))

    for name, data, ctype in entries:
        zi = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
        zi.compress_type = ctype
        zi.external_attr = 0o644 << 16
        if ctype == zipfile.ZIP_STORED:
            cur_pos = zout.fp.tell()
            fname_len = len(name.encode('utf-8'))
            # Local file header = 30 bytes + fname_len + extra_len
            data_offset = cur_pos + 30 + fname_len
            pad = (4 - (data_offset % 4)) % 4
            if pad:
                zi.extra = b'\x00' * pad
        zout.writestr(zi, data)

# Verify exact 4-byte alignment of resources.arsc
with open(out_apk, 'rb') as f:
    with zipfile.ZipFile(out_apk, 'r') as zchk:
        info = zchk.getinfo('resources.arsc')
        f.seek(info.header_offset)
        sig, _, _, _, _, _, _, _, _, fn_len, ex_len = struct.unpack('<IHHHHHIIIHH', f.read(30))
        assert sig == 0x04034b50, 'Invalid local header'
        data_pos = info.header_offset + 30 + fn_len + ex_len
        print(f"resources.arsc: compress={info.compress_type}, data_offset={data_pos}, mod4={data_pos % 4}")
        assert info.compress_type == zipfile.ZIP_STORED, 'resources.arsc must be uncompressed'
        assert data_pos % 4 == 0, 'resources.arsc must be 4-byte aligned'
PY

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias pantauanak \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass pantau123 \
    -keypass pantau123 \
    -dname "CN=PantauAnak, OU=Family, O=PantauAnak, L=KL, S=WP, C=MY"
fi

apksigner sign \
  --ks "$KEYSTORE" \
  --ks-key-alias pantauanak \
  --ks-pass pass:pantau123 \
  --key-pass pass:pantau123 \
  --out "$SIGNED_APK" \
  "$ALIGNED_APK"

apksigner verify --verbose "$SIGNED_APK"
rm -f "$RAW_APK" "$ALIGNED_APK"

# Keep server/app-version.json in sync with AndroidManifest.xml
python3 - "$SCRIPT_DIR/AndroidManifest.xml" "$SCRIPT_DIR/../server/app-version.json" << 'PY'
import sys, re, json, os
manifest_path, out_path = sys.argv[1], sys.argv[2]
txt = open(manifest_path, 'r', encoding='utf-8').read()
vc = int(re.search(r'versionCode="(\d+)"', txt).group(1))
vn = re.search(r'versionName="([^"]+)"', txt).group(1)
existing = {}
if os.path.exists(out_path):
    try: existing = json.load(open(out_path, 'r', encoding='utf-8'))
    except Exception: pass
existing['versionCode'] = vc
existing['versionName'] = vn
json.dump(existing, open(out_path, 'w', encoding='utf-8'), indent=2)
print(f"Synced app-version.json -> v{vn} (code {vc})")
PY

ls -lh "$SIGNED_APK"
echo "✅ APK aligned & signed berjaya dibina: $SIGNED_APK"
