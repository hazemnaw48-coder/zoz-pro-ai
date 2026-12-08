import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Test-only values come from local.properties (never committed) or -P / environment. Nothing is
// hardcoded in source, and the build fails closed to an empty value which disables all delivery.
val localProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

fun rawProp(name: String): String =
    (project.findProperty(name) as String?)
        ?: localProps.getProperty(name)
        ?: System.getenv(name.uppercase().replace('.', '_'))
        ?: ""

// Passwords and aliases are filtered to a safe alphabet. A file path is not: filtering it would
// strip the separators and leave a path that does not exist.
fun testProp(name: String): String {
    val raw = rawProp(name)
    return raw.filter { it.isLetterOrDigit() || it == '-' || it == '_' }
}

val testStoreFile = rawProp("zozTestStoreFile")
val testStorePassword = testProp("zozTestStorePassword")
val testKeyAlias = testProp("zozTestKeyAlias")

android {
    namespace = "com.zozpro.flowbridge"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.zozpro.flowbridge.auto2"
        minSdk = 26
        targetSdk = 35
        versionCode = 61
        versionName = "1.2.1-side"
    }
    signingConfigs {
        create("testRelease") {
            if (testStoreFile.isNotEmpty() && testStorePassword.isNotEmpty() && testKeyAlias.isNotEmpty()) {
                storeFile = file(testStoreFile)
                storePassword = testStorePassword
                keyAlias = testKeyAlias
                keyPassword = testStorePassword
            }
        }
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".sbstest"
            versionNameSuffix = "-sbs"
        }
        release {
            isMinifyEnabled = false
            applicationIdSuffix = ".sbstest"
            // The owner names this release 1.2.1-side exactly; the debug variant keeps its -sbs suffix.
            // No signing key is created without the owner's explicit approval: until a dedicated
            // test keystore is provided through build properties, the release build type is signed
            // with the build key so it can still be installed for a single device test.
            signingConfig =
                if (testStoreFile.isNotEmpty() && testStorePassword.isNotEmpty() && testKeyAlias.isNotEmpty()) {
                    signingConfigs.getByName("testRelease")
                } else {
                    signingConfigs.getByName("debug")
                }
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.core:core-ktx:1.15.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
}
