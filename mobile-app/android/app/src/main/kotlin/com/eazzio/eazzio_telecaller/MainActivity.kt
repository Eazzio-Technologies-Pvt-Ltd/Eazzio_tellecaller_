package com.eazzio.eazzio_telecaller

import android.content.Intent
import android.content.Context
import android.app.ActivityManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import android.os.Build

class MainActivity: FlutterActivity() {
    private val CHANNEL = "com.eazzio.eazzio_telecaller/app_control"
    private var pendingCallLogPermissionResult: MethodChannel.Result? = null

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 101 && pendingCallLogPermissionResult != null) {
            val granted = grantResults.isNotEmpty() &&
                grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED
            pendingCallLogPermissionResult?.success(granted)
            pendingCallLogPermissionResult = null
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL).setMethodCallHandler { call, result ->
            if (call.method == "bringToForeground") {
                var success = false
                
                // Method 1: Try bringing task to front (requires REORDER_TASKS)
                try {
                    val activityManager = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                    activityManager.moveTaskToFront(taskId, ActivityManager.MOVE_TASK_WITH_HOME)
                    success = true
                } catch (e: Exception) {
                    android.util.Log.d("MainActivity", "moveTaskToFront failed: ${e.message}")
                }

                // Method 2: Try standard startActivity
                if (!success) {
                    try {
                        val intent = Intent(this, MainActivity::class.java)
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                        startActivity(intent)
                        success = true
                    } catch (e: Exception) {
                        android.util.Log.d("MainActivity", "startActivity failed: ${e.message}")
                    }
                }

                // Method 3: Try system-delegated PendingIntent
                if (!success) {
                    try {
                        val intent = Intent(this, MainActivity::class.java)
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                        val pendingIntent = android.app.PendingIntent.getActivity(
                            this,
                            0,
                            intent,
                            android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
                        )
                        pendingIntent.send()
                        success = true
                    } catch (e: Exception) {
                        android.util.Log.d("MainActivity", "PendingIntent failed: ${e.message}")
                    }
                }

                if (success) {
                    result.success(true)
                } else {
                    result.error("FOREGROUND_FAILED", "All foreground methods failed", null)
                }
            } else if (call.method == "checkCallLogPermission") {
                val granted = androidx.core.content.ContextCompat.checkSelfPermission(
                    this,
                    android.Manifest.permission.READ_CALL_LOG
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
                result.success(granted)
            } else if (call.method == "requestCallLogPermission") {
                val alreadyGranted = androidx.core.content.ContextCompat.checkSelfPermission(
                    this,
                    android.Manifest.permission.READ_CALL_LOG
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
                if (alreadyGranted) {
                    result.success(true)
                } else {
                    pendingCallLogPermissionResult = result
                    androidx.core.app.ActivityCompat.requestPermissions(
                        this,
                        arrayOf(android.Manifest.permission.READ_CALL_LOG),
                        101
                    )
                }
            } else if (call.method == "getLastCallDetails") {
                try {
                    val cursor = contentResolver.query(
                        android.provider.CallLog.Calls.CONTENT_URI,
                        arrayOf(
                            android.provider.CallLog.Calls.NUMBER,
                            android.provider.CallLog.Calls.DURATION,
                            android.provider.CallLog.Calls.TYPE,
                            android.provider.CallLog.Calls.DATE
                        ),
                        null,
                        null,
                        "${android.provider.CallLog.Calls.DATE} DESC LIMIT 1"
                    )
                    
                    if (cursor != null && cursor.moveToFirst()) {
                        val numberIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.NUMBER)
                        val durationIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.DURATION)
                        val typeIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.TYPE)
                        val dateIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.DATE)
                        
                        val number = if (numberIndex != -1) cursor.getString(numberIndex) else ""
                        val duration = if (durationIndex != -1) cursor.getInt(durationIndex) else 0
                        val type = if (typeIndex != -1) cursor.getInt(typeIndex) else 0
                        val date = if (dateIndex != -1) cursor.getLong(dateIndex) else 0L
                        
                        cursor.close()
                        
                        val resultData = hashMapOf<String, Any>(
                            "number" to number,
                            "duration" to duration,
                            "type" to type,
                            "date" to date
                        )
                        result.success(resultData)
                    } else {
                        cursor?.close()
                        result.success(null)
                    }
                } catch (e: Exception) {
                    result.error("CALL_LOG_ERROR", e.message, null)
                }
            } else if (call.method == "getAvailableSims") {
                if (androidx.core.content.ContextCompat.checkSelfPermission(
                        this,
                        android.Manifest.permission.READ_PHONE_STATE
                    ) != android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    result.error("PERMISSION_DENIED", "READ_PHONE_STATE permission is required to get SIM info", null)
                    return@setMethodCallHandler
                }
                try {
                    val simList = mutableListOf<Map<String, Any>>()
                    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP_MR1) {
                        val subscriptionManager = getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as android.telephony.SubscriptionManager
                        val activeSubscriptions = subscriptionManager.activeSubscriptionInfoList
                        if (activeSubscriptions != null) {
                            for (info in activeSubscriptions) {
                                val simInfo = mapOf<String, Any>(
                                    "slotIndex" to info.simSlotIndex,
                                    "subscriptionId" to info.subscriptionId,
                                    "displayName" to info.displayName.toString(),
                                    "carrierName" to info.carrierName.toString()
                                )
                                simList.add(simInfo)
                            }
                        }
                    }
                    result.success(simList)
                } catch (e: Exception) {
                    result.error("SIM_ERROR", e.message, null)
                }
            } else if (call.method == "dialWithSim") {
                val phoneNumber = call.argument<String>("phoneNumber")
                val slotIndex = call.argument<Int>("slotIndex")
                val subId = call.argument<Int>("subscriptionId")
                
                if (phoneNumber == null) {
                    result.error("BAD_ARGS", "phoneNumber is required", null)
                    return@setMethodCallHandler
                }
                
                if (androidx.core.content.ContextCompat.checkSelfPermission(
                        this,
                        android.Manifest.permission.CALL_PHONE
                    ) != android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    result.error("PERMISSION_DENIED", "CALL_PHONE permission is required to make calls", null)
                    return@setMethodCallHandler
                }

                try {
                    val uri = android.net.Uri.fromParts("tel", phoneNumber, null)
                    val intent = Intent(Intent.ACTION_CALL, uri)
                    intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK

                    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M) {
                        val telecomManager = getSystemService(Context.TELECOM_SERVICE) as android.telecom.TelecomManager
                        val phoneAccounts = telecomManager.callCapablePhoneAccounts
                        var targetAccountHandle: android.telecom.PhoneAccountHandle? = null

                        if (subId != null && subId != -1) {
                            for (handle in phoneAccounts) {
                                if (handle.id.contains(subId.toString())) {
                                    targetAccountHandle = handle
                                    break
                                }
                            }
                        }

                        if (targetAccountHandle == null && slotIndex != null) {
                            for (handle in phoneAccounts) {
                                if (handle.id.contains(slotIndex.toString())) {
                                    targetAccountHandle = handle
                                    break
                                }
                            }
                            if (targetAccountHandle == null && slotIndex in 0 until phoneAccounts.size) {
                                targetAccountHandle = phoneAccounts[slotIndex]
                            }
                        }

                        if (targetAccountHandle != null) {
                            intent.putExtra(android.telecom.TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, targetAccountHandle)
                        }
                    }
                    
                    if (slotIndex != null) {
                        intent.putExtra("com.android.phone.extra.slot", slotIndex)
                        intent.putExtra("simSlot", slotIndex)
                    }
                    if (subId != null && subId != -1) {
                        intent.putExtra("subscription", subId)
                    }

                    startActivity(intent)
                    result.success(true)
                } catch (e: Exception) {
                    result.error("DIAL_ERROR", e.message, null)
                }
            } else if (call.method == "getRecentCallLogs") {
                if (androidx.core.content.ContextCompat.checkSelfPermission(
                        this,
                        android.Manifest.permission.READ_CALL_LOG
                    ) != android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    result.error("PERMISSION_DENIED", "READ_CALL_LOG permission is required to read call logs", null)
                    return@setMethodCallHandler
                }
                val limit = call.argument<Int>("limit") ?: 20
                try {
                    val cursor = contentResolver.query(
                        android.provider.CallLog.Calls.CONTENT_URI,
                        arrayOf(
                            android.provider.CallLog.Calls.NUMBER,
                            android.provider.CallLog.Calls.DURATION,
                            android.provider.CallLog.Calls.TYPE,
                            android.provider.CallLog.Calls.DATE
                        ),
                        null,
                        null,
                        "${android.provider.CallLog.Calls.DATE} DESC LIMIT $limit"
                    )
                    
                    val list = mutableListOf<Map<String, Any>>()
                    if (cursor != null && cursor.moveToFirst()) {
                        val numberIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.NUMBER)
                        val durationIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.DURATION)
                        val typeIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.TYPE)
                        val dateIndex = cursor.getColumnIndex(android.provider.CallLog.Calls.DATE)
                        
                        do {
                            val number = if (numberIndex != -1) (cursor.getString(numberIndex) ?: "") else ""
                            val duration = if (durationIndex != -1) cursor.getInt(durationIndex) else 0
                            val type = if (typeIndex != -1) cursor.getInt(typeIndex) else 0
                            val date = if (dateIndex != -1) cursor.getLong(dateIndex) else 0L
                            
                            val callInfo = mapOf<String, Any>(
                                "number" to number,
                                "duration" to duration,
                                "type" to type,
                                "date" to date
                            )
                            list.add(callInfo)
                        } while (cursor.moveToNext())
                        cursor.close()
                    } else {
                        cursor?.close()
                    }
                    result.success(list)
                } catch (e: Exception) {
                    result.error("CALL_LOG_ERROR", e.message, null)
                }
            } else if (call.method == "checkDefaultDialerRole") {
                val isDefault = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val roleManager = getSystemService(Context.ROLE_SERVICE) as android.app.role.RoleManager
                    roleManager.isRoleHeld(android.app.role.RoleManager.ROLE_DIALER)
                } else {
                    val telecomManager = getSystemService(Context.TELECOM_SERVICE) as android.telecom.TelecomManager
                    telecomManager.defaultDialerPackage == packageName
                }
                result.success(isDefault)
            } else if (call.method == "requestDefaultDialerRole") {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val roleManager = getSystemService(Context.ROLE_SERVICE) as android.app.role.RoleManager
                        val intent = roleManager.createRequestRoleIntent(android.app.role.RoleManager.ROLE_DIALER)
                        startActivityForResult(intent, 2026)
                    } else {
                        val intent = Intent(android.telecom.TelecomManager.ACTION_CHANGE_DEFAULT_DIALER)
                        intent.putExtra(android.telecom.TelecomManager.EXTRA_CHANGE_DEFAULT_DIALER_PACKAGE_NAME, packageName)
                        startActivity(intent)
                    }
                    result.success(true)
                } catch (e: Exception) {
                    result.error("DIALER_ROLE_ERROR", e.message, null)
                }
            } else if (call.method == "isIgnoringBatteryOptimizations") {
                val powerManager = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
                val isIgnoring = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    powerManager.isIgnoringBatteryOptimizations(packageName)
                } else {
                    true
                }
                result.success(isIgnoring)
            } else if (call.method == "requestIgnoreBatteryOptimizations") {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        val intent = Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                        intent.data = android.net.Uri.parse("package:$packageName")
                        startActivity(intent)
                    }
                    result.success(true)
                } catch (e: Exception) {
                    result.error("BATTERY_OPTIMIZATION_ERROR", e.message, null)
                }
            } else if (call.method == "startTrackingService") {
                try {
                    val serviceIntent = Intent(this, CallTrackingService::class.java)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(serviceIntent)
                    } else {
                        startService(serviceIntent)
                    }
                    result.success(true)
                } catch (e: Exception) {
                    result.error("SERVICE_START_ERROR", e.message, null)
                }
            } else if (call.method == "checkUsageStatsPermission") {
                try {
                    val appOps = getSystemService(Context.APP_OPS_SERVICE) as android.app.AppOpsManager
                    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        appOps.unsafeCheckOpNoThrow(
                            android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                            android.os.Process.myUid(),
                            packageName
                        )
                    } else {
                        @Suppress("DEPRECATION")
                        appOps.checkOpNoThrow(
                            android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                            android.os.Process.myUid(),
                            packageName
                        )
                    }
                    var granted = if (mode == android.app.AppOpsManager.MODE_DEFAULT) {
                        checkCallingOrSelfPermission(android.Manifest.permission.PACKAGE_USAGE_STATS) ==
                            android.content.pm.PackageManager.PERMISSION_GRANTED
                    } else {
                        mode == android.app.AppOpsManager.MODE_ALLOWED
                    }
                    if (!granted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1) {
                        val usm = getSystemService(Context.USAGE_STATS_SERVICE) as android.app.usage.UsageStatsManager
                        val now = System.currentTimeMillis()
                        val stats = usm.queryUsageStats(
                            android.app.usage.UsageStatsManager.INTERVAL_DAILY,
                            now - 24 * 60 * 60 * 1000L,
                            now
                        )
                        if (stats != null && stats.isNotEmpty()) {
                            granted = true
                        }
                    }
                    result.success(granted)
                } catch (e: Exception) {
                    result.success(false)
                }
            } else if (call.method == "openUsageStatsSettings") {
                try {
                    val intent = Intent(android.provider.Settings.ACTION_USAGE_ACCESS_SETTINGS)
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    result.success(true)
                } catch (e: Exception) {
                    result.error("USAGE_SETTINGS_ERROR", e.message, null)
                }
            } else if (call.method == "getAllowedWorkAppUsage") {
                try {
                    val allowedList = call.argument<List<String>>("allowedPackages") ?: emptyList()
                    val allowedSet = allowedList.toSet()
                    val startMs = (call.argument<Number>("startMs")?.toLong()) ?: (System.currentTimeMillis() - 86400000L)
                    val endMs = (call.argument<Number>("endMs")?.toLong()) ?: System.currentTimeMillis()

                    if (allowedSet.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP_MR1) {
                        result.success(emptyList<Map<String, Any>>())
                        return@setMethodCallHandler
                    }

                    val usm = getSystemService(Context.USAGE_STATS_SERVICE) as android.app.usage.UsageStatsManager
                    val events = usm.queryEvents(startMs, endMs)
                    val event = android.app.usage.UsageEvents.Event()
                    val activeStarts = mutableMapOf<String, Long>()
                    val intervals = mutableListOf<Map<String, Any>>()

                    while (events.hasNextEvent()) {
                        events.getNextEvent(event)
                        val pkg = event.packageName ?: continue

                        // Screen-off closes any open foreground interval
                        if (event.eventType == android.app.usage.UsageEvents.Event.SCREEN_NON_INTERACTIVE) {
                            for ((openPkg, sTime) in activeStarts.toMap()) {
                                if (event.timeStamp > sTime) {
                                    intervals.add(mapOf(
                                        "packageName" to openPkg,
                                        "startMs" to sTime,
                                        "endMs" to event.timeStamp
                                    ))
                                }
                            }
                            activeStarts.clear()
                            continue
                        }

                        if (!allowedSet.contains(pkg)) continue

                        val isResumed = event.eventType == android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND ||
                            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && event.eventType == android.app.usage.UsageEvents.Event.ACTIVITY_RESUMED)
                        val isPaused = event.eventType == android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND ||
                            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && event.eventType == android.app.usage.UsageEvents.Event.ACTIVITY_PAUSED)

                        if (isResumed) {
                            activeStarts[pkg] = event.timeStamp
                        } else if (isPaused) {
                            val sTime = activeStarts.remove(pkg)
                            if (sTime != null && event.timeStamp > sTime) {
                                intervals.add(mapOf(
                                    "packageName" to pkg,
                                    "startMs" to sTime,
                                    "endMs" to event.timeStamp
                                ))
                            }
                        }
                    }

                    // Close any still-open allowed app intervals at endMs
                    for ((openPkg, sTime) in activeStarts) {
                        if (endMs > sTime) {
                            intervals.add(mapOf(
                                "packageName" to openPkg,
                                "startMs" to sTime,
                                "endMs" to endMs
                            ))
                        }
                    }

                    result.success(intervals)
                } catch (e: Exception) {
                    result.error("USAGE_STATS_ERROR", e.message, null)
                }
            } else if (call.method == "isScreenInteractive") {
                val pm = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
                result.success(pm.isInteractive)
            } else if (call.method == "getDeviceInfo") {
                val pInfo = packageManager.getPackageInfo(packageName, 0)
                result.success(mapOf(
                    "platform" to "android",
                    "manufacturer" to (Build.MANUFACTURER ?: ""),
                    "model" to (Build.MODEL ?: ""),
                    "appVersion" to (pInfo.versionName ?: "1.0.0")
                ))
            } else {
                result.notImplemented()
            }
        }

        // Auto start foreground tracking service on app load
        try {
            val serviceIntent = Intent(this, CallTrackingService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(serviceIntent)
            } else {
                startService(serviceIntent)
            }
        } catch (e: Exception) {
            android.util.Log.e("MainActivity", "Failed to auto-start call tracking service: ${e.message}")
        }
    }
}
