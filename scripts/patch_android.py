"""Run after `npx cap add android`: copies the native bubble code in and edits AndroidManifest.xml.

    python scripts/patch_android.py
"""
import pathlib
import re
import shutil
import sys

root = pathlib.Path(__file__).resolve().parent.parent
native = root / "android-native"
app = root / "android" / "app" / "src" / "main"
manifest = app / "AndroidManifest.xml"
if not manifest.exists():
    sys.exit("android/ folder not found. Run: npx cap add android")

# Java files (this replaces the default MainActivity so the bubble plugin is registered)
java_dir = app / "java" / "com" / "codeda" / "chesscoach"
java_dir.mkdir(parents=True, exist_ok=True)
for f in (native / "java").glob("*.java"):
    shutil.copy(f, java_dir / f.name)

# a fixed signing key: every build is signed the same way, so a new APK installs over the old app
shutil.copy(native / "chess-debug.keystore", root / "android" / "app" / "chess-debug.keystore")
gradle = root / "android" / "app" / "build.gradle"
g = gradle.read_text(encoding="utf-8")
if "chess-debug.keystore" not in g:
    g = g.replace("    buildTypes {", """    signingConfigs {
        debug {
            storeFile file("chess-debug.keystore")
            storePassword "android"
            keyAlias "signaldebug"
            keyPassword "android"
        }
    }
    buildTypes {""", 1)
    gradle.write_text(g, encoding="utf-8")

# icons and drawables
shutil.copytree(native / "res", app / "res", dirs_exist_ok=True)

text = manifest.read_text(encoding="utf-8")
if "BubbleService" not in text:
    permissions = """
    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
"""
    components = """
        <service
            android:name=".BubbleService"
            android:exported="false"
            android:foregroundServiceType="mediaProjection|specialUse">
            <property
                android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="floating chess bubble shown over other apps" />
        </service>
"""
    text = text.replace("</application>", components + "    </application>", 1)
    text = text.replace("</manifest>", permissions + "</manifest>", 1)
    manifest.write_text(text, encoding="utf-8")

# opening screen: replace Capacitor's default launch picture with the Codeda logo on navy
styles = app / "res" / "values" / "styles.xml"
st = styles.read_text(encoding="utf-8")
if "splash_bg" not in st:
    new_style = """<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">@color/ic_launcher_background</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/splash_logo</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
        <item name="android:background">@drawable/splash_bg</item>
    </style>"""
    st2 = re.sub(r'<style name="AppTheme.NoActionBarLaunch".*?</style>', new_style, st, flags=re.S)
    if st2 == st:
        sys.exit("Could not find AppTheme.NoActionBarLaunch in styles.xml")
    styles.write_text(st2, encoding="utf-8")
for old in (app / "res").glob("drawable-*/splash.png"):
    old.unlink()
if (app / "res" / "drawable" / "splash.png").exists():
    (app / "res" / "drawable" / "splash.png").unlink()
print("Android project patched: bubble code, icons and manifest are in place.")
