package app.stockwise.manager

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal

/** Asks the person to prove it is them (fakes in tests). */
interface AppLock {
    /** True when the phone has a screen lock set up; without one there is nothing to check against. */
    val available: Boolean
    fun ask(title: String, subtitle: String, onResult: (Boolean) -> Unit)
}

/**
 * The phone's own check: fingerprint or face where the phone has one, otherwise its screen PIN, pattern or password.
 * The app never sees the fingerprint or the PIN; Android only says yes or no.
 */
class DeviceLock(private val activity: Activity) : AppLock {
    private val keyguard get() = activity.getSystemService(KeyguardManager::class.java)
    private var pending: ((Boolean) -> Unit)? = null
    private var asking = false
    override val available: Boolean get() = keyguard?.isDeviceSecure == true

    override fun ask(title: String, subtitle: String, onResult: (Boolean) -> Unit) {
        if (!available) { onResult(true); return }
        if (asking) return
        asking = true
        val done = { ok: Boolean -> asking = false; onResult(ok) }
        if (Build.VERSION.SDK_INT >= 29) {
            val ok = runCatching {
                val b = BiometricPrompt.Builder(activity).setTitle(title).setSubtitle(subtitle)
                if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                else @Suppress("DEPRECATION") b.setDeviceCredentialAllowed(true)
                b.build().authenticate(CancellationSignal(), activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { done(true) }
                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) { done(false) }
                })
            }.isSuccess
            if (!ok) done(false)
        } else {
            // Android 8 and 9: the phone's "confirm your screen lock" screen, which also takes a fingerprint where there is one.
            @Suppress("DEPRECATION")
            val i = keyguard?.createConfirmDeviceCredentialIntent(title, subtitle)
            if (i == null) done(true) else { pending = done; @Suppress("DEPRECATION") activity.startActivityForResult(i, REQUEST) }
        }
    }

    /** Called by the Activity with the answer from the Android 8–9 screen. */
    fun onResult(requestCode: Int, resultCode: Int) {
        if (requestCode != REQUEST) return
        val p = pending; pending = null
        p?.invoke(resultCode == Activity.RESULT_OK)
    }

    companion object { const val REQUEST = 4711 }
}
