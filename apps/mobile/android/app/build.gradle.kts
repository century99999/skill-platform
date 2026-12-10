plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val pushVendors = providers.environmentVariable("JPUSH_ANDROID_VENDORS").orNull
    ?.split(",")?.map(String::trim)?.filter(String::isNotEmpty)?.toSet().orEmpty()
val vendorFields = mapOf(
    "xiaomi" to listOf("XIAOMI_APPID", "XIAOMI_APPKEY"),
    "vivo" to listOf("VIVO_APPID", "VIVO_APPKEY"),
    "oppo" to listOf("OPPO_APPID", "OPPO_APPKEY", "OPPO_APPSECRET"),
    "honor" to listOf("HONOR_APPID"),
    "huawei" to emptyList(),
)
require(pushVendors.all(vendorFields::containsKey)) { "Unsupported JPUSH_ANDROID_VENDORS" }
fun requiredPushValue(name: String): String =
    providers.environmentVariable(name).orNull?.takeIf(String::isNotBlank)
        ?: error("Missing Android push configuration: $name")

android {
    namespace = "com.skillplatform.skill_platform"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.skillplatform.skill_platform"
        for (vendor in pushVendors) {
            for (field in vendorFields.getValue(vendor)) {
                val value = requiredPushValue(field)
                manifestPlaceholders[field] = if (vendor == "oppo") "OP-$value" else value
            }
        }
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    buildTypes {
        release {
            // TODO: Add your own signing config for the release build.
            // Signing with the debug keys for now, so `flutter run --release` works.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    val sdk = "6.3.1" // Matches the JPush version in jpush_flutter 3.6.4.
    for (vendor in pushVendors) {
        implementation("cn.jiguang.sdk.plugin:$vendor:$sdk")
    }
    if ("huawei" in pushVendors) {
        require(file("agconnect-services.json").isFile) {
            "Supply Huawei agconnect-services.json for this application."
        }
        implementation("com.huawei.hms:push:6.13.0.300")
    }
    for ((vendor, artifactVariable) in listOf("oppo" to "OPPO_PUSH_AAR", "honor" to "HONOR_PUSH_AAR")) {
        if (vendor in pushVendors) {
            val vendorSdk = file(requiredPushValue(artifactVariable))
            require(vendorSdk.isFile && vendorSdk.extension == "aar") { "$artifactVariable must identify a vendor AAR" }
            implementation(files(vendorSdk))
        }
    }
}
