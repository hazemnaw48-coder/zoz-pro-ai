plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.zozpro.nabdhub"
    compileSdk = 35
    defaultConfig {
        // New identity: does not replace the existing com.zozpro.notifagent project.
        applicationId = "com.zozpro.nabdhub"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-hub"
    }
    // Release signing is read only from the environment, never from the repo.
    val ksPath = System.getenv("NABD_KEYSTORE_PATH")
    val ksPass = System.getenv("NABD_KEYSTORE_PASSWORD")
    signingConfigs {
        create("release") {
            if (ksPath != null && ksPass != null) {
                storeFile = file(ksPath)
                storePassword = ksPass
                keyAlias = "nabd"
                keyPassword = ksPass
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            if (ksPath != null && ksPass != null) {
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
    testOptions { unitTests.all { it.testLogging.showStandardStreams = true } }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.15.0")
    testImplementation("junit:junit:4.13.2")
}
