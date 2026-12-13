import java.util.Properties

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

val keystoreProperties = Properties().apply {
    val propsFile = rootProject.file("key.properties")
    if (propsFile.isFile) {
        propsFile.inputStream().use(::load)
    }
}
fun signingValue(propKey: String, envKey: String): String? =
    providers.environmentVariable(envKey).orNull?.takeIf(String::isNotBlank)
        ?: keystoreProperties.getProperty(propKey)?.takeIf(String::isNotBlank)

val releaseStorePath = signingValue("storeFile", "ANDROID_KEYSTORE_PATH")
val releaseStorePassword = signingValue("storePassword", "ANDROID_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingValue("keyAlias", "ANDROID_KEY_ALIAS")
val releaseKeyPassword = signingValue("keyPassword", "ANDROID_KEY_PASSWORD")
val hasReleaseSigning = listOf(
    releaseStorePath,
    releaseStorePassword,
    releaseKeyAlias,
    releaseKeyPassword,
).all { !it.isNullOrBlank() }
val allowTestSigning = providers.gradleProperty("useTestSigning").orNull == "true" ||
    providers.environmentVariable("ANDROID_ALLOW_TEST_SIGNING").orNull == "true"

android {
    namespace = "com.skillplatform.skill_platform"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        val appId = providers.environmentVariable("ANDROID_APPLICATION_ID").orNull
            ?.takeIf(String::isNotBlank) ?: "com.skillplatform.skill_platform"
        applicationId = appId
        manifestPlaceholders["APP_CHANNEL"] = "official"
        // JPush also accepts the public AppKey at setup after push consent.
        manifestPlaceholders["JPUSH_PKGNAME"] = appId
        manifestPlaceholders["JPUSH_CHANNEL"] = "skill-platform"
        manifestPlaceholders["JPUSH_APPKEY"] =
            providers.environmentVariable("JPUSH_APP_KEY").orNull?.trim().orEmpty()
        for (vendor in pushVendors) {
            for (field in vendorFields.getValue(vendor)) {
                val value = requiredPushValue(field)
                manifestPlaceholders[field] = if (vendor == "oppo") "OP-$value" else value
            }
        }
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    flavorDimensions += "channel"
    productFlavors {
        create("official") {
            dimension = "channel"
            manifestPlaceholders["APP_CHANNEL"] = "official"
        }
        create("huawei") {
            dimension = "channel"
            manifestPlaceholders["APP_CHANNEL"] = "huawei"
        }
        create("xiaomi") {
            dimension = "channel"
            manifestPlaceholders["APP_CHANNEL"] = "xiaomi"
        }
        create("oppo") {
            dimension = "channel"
            manifestPlaceholders["APP_CHANNEL"] = "oppo"
        }
        create("vivo") {
            dimension = "channel"
            manifestPlaceholders["APP_CHANNEL"] = "vivo"
        }
        create("yingyongbao") {
            dimension = "channel"
            manifestPlaceholders["APP_CHANNEL"] = "yingyongbao"
        }
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = when {
                hasReleaseSigning -> signingConfigs.getByName("release")
                allowTestSigning -> signingConfigs.getByName("debug")
                else -> null
            }
        }
    }
}

gradle.taskGraph.whenReady {
    val buildingRelease = allTasks.any {
        it.name.contains("Release", ignoreCase = false) &&
            (it.name.startsWith("assemble") || it.name.startsWith("bundle"))
    }
    if (buildingRelease && !hasReleaseSigning && !allowTestSigning) {
        error(
            "Release build requires android/key.properties or ANDROID_KEYSTORE_* env vars " +
                "(pass -PuseTestSigning=true for local test-signed release artifacts)."
        )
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
