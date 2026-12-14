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
UNSIGNED_APK="$BUILD_DIR/PantauAnak-unsigned.apk"
SIGNED_APK="$BUILD_DIR/PantauAnak.apk"
KEYSTORE="$BUILD_DIR/pantau-debug.jks"

rm -rf "$GEN_DIR" "$OBJ_DIR" "$DEX_DIR" "$RES_ZIP" "$UNSIGNED_APK" "$SIGNED_APK"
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
  -o "$UNSIGNED_APK" \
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

echo "5/5 Packaging classes.dex & signing APK..."
python3 - "$UNSIGNED_APK" "$DEX_DIR/classes.dex" << 'PY'
import sys, zipfile
apk_path, dex_path = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(apk_path, 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(dex_path, 'classes.dex')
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
  "$UNSIGNED_APK"

apksigner verify --verbose "$SIGNED_APK"
ls -lh "$SIGNED_APK"
echo "✅ APK berjaya dibina: $SIGNED_APK"
