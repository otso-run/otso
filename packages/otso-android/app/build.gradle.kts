plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "run.otso.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "run.otso.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        // IndieAuth client ID: the page that describes the app, as on iOS.
        buildConfigField("String", "OTSO_CLIENT_ID", "\"${providers.gradleProperty("otsoClientId").getOrElse("https://www.otso.run/app/")}\"")
        // Otso's GitHub OAuth app for Drafts on GitHub (device flow, no secret). Pass -PotsoGitHubClientId= (empty) for token sign-in only.
        buildConfigField("String", "OTSO_GITHUB_CLIENT_ID", "\"${providers.gradleProperty("otsoGitHubClientId").getOrElse("Ov23liFMoaYNJoaP3dUF")}\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        // The automerge jar carries desktop libraries for core's tests; Android gets its own from androidnative.
        resources.excludes += "native/**"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation(project(":core"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.androidx.browser)
    implementation(libs.coil.compose)
    implementation(libs.glance.appwidget)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.automerge.android)
    implementation(libs.okhttp)
    debugImplementation(libs.compose.ui.tooling)
}
