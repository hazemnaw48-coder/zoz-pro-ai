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
        versionCode = 1
        versionName = "0.1.0-v1-local"
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint { abortOnError = true }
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
