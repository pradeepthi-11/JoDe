package com.jode.app

import android.app.Activity
import android.app.Application
import android.content.res.Configuration
import android.os.Bundle

import com.jode.app.BuildConfig
import com.jode.app.push.JoDeNotificationChannels
import com.jode.app.push.JoDeOverlayController
import com.jode.app.push.JoDePushVibrationPackage
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

class MainApplication : Application(), ReactApplication {
  private var startedActivities = 0

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
          add(JoDePushVibrationPackage())
        }
    )
  }

  override fun onCreate() {
    super.onCreate()
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
    JoDeNotificationChannels.ensureAllChannels(this)
    JoDeOverlayController.initApplicationContext(this)
    registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
      override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}

      override fun onActivityStarted(activity: Activity) {
        startedActivities += 1
        JoDeOverlayController.markActivityStartedCount(startedActivities, applicationContext)
      }

      override fun onActivityResumed(activity: Activity) {
        if (startedActivities <= 0) {
          startedActivities = 1
          JoDeOverlayController.markActivityStartedCount(startedActivities, applicationContext)
        }
      }

      override fun onActivityPaused(activity: Activity) {}

      override fun onActivityStopped(activity: Activity) {
        startedActivities = maxOf(0, startedActivities - 1)
        JoDeOverlayController.markActivityStartedCount(startedActivities, applicationContext)
      }

      override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
      override fun onActivityDestroyed(activity: Activity) {}
    })
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    JoDeOverlayController.refreshLayoutForConfiguration(this)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
