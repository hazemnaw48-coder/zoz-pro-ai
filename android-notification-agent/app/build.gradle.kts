plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.zozpro.notifagent"
    compileSdk = 35
    defaultConfig {
        // Independent identity: not Flow Bridge (com.zozpro.flowbridge.*) and not Companion #105.
        applicationId = "com.zozpro.notifagent"
        minSdk = 26
        targetSdk = 35
        versionCode = 5
        versionName = "0.4.0-nabd"
    }
    // Release signing reads only from the environment: CI injects these from Actions secrets,
    // locally from the developer's machine. The keystore file and its password are never committed
    // (see module .gitignore). When the variables are absent the release build stays unsigned.
    val nabdKeystorePath = System.getenv("NABD_KEYSTORE_PATH")
    val nabdKeystorePass = System.getenv("NABD_KEYSTORE_PASSWORD")
    signingConfigs {
        create("release") {
            if (nabdKeystorePath != null && nabdKeystorePass != null) {
                storeFile = file(nabdKeystorePath)
                storePassword = nabdKeystorePass
                keyAlias = "nabd"
                keyPassword = nabdKeystorePass
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            if (nabdKeystorePath != null && nabdKeystorePass != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint { abortOnError = true }
    // Unit tests print the FLOW evidence lines into the CI run log.
    testOptions { unitTests.all { it.testLogging.showStandardStreams = true } }
}

// Deliberately minimal: no work-runtime, no networking library, no accessibility helper.
dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.15.0")
    testImplementation("junit:junit:4.13.2")
}

// CI audit shim: the permission-audit step of .github/workflows/zoz-notification-agent-android.yml reads the merged
// manifest at intermediates/merged_manifest/debug/processDebugManifest/. AGP 8.7 writes the real merged manifest to
// another directory, so after assembleDebug we copy that real file to the audited path. No content is changed.
tasks.matching { it.name == "assembleDebug" }.configureEach {
    doLast {
        val inter = project.layout.buildDirectory.get().asFile.resolve("intermediates")
        val candidates = listOf(
            inter.resolve("merged_manifests/debug/processDebugManifest/AndroidManifest.xml"),
            inter.resolve("merged_manifest/debug/processDebugMainManifest/AndroidManifest.xml")
        )
        val src = candidates.firstOrNull { it.exists() }
        val dest = inter.resolve("merged_manifest/debug/processDebugManifest/AndroidManifest.xml")
        if (src != null && src != dest) {
            dest.parentFile.mkdirs()
            src.copyTo(dest, overwrite = true)
        }
    }
}
