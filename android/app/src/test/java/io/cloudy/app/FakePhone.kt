package io.cloudy.app

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import java.io.File

/** As much of a phone as [io.cloudy.app.data.Session] and [io.cloudy.app.data.Offline] need: a folder and settings in memory. */
class FakePhone(private val files: File) : ContextWrapper(null) {
    private val prefs = HashMap<String, FakePrefs>()
    override fun getFilesDir(): File = files
    override fun getSharedPreferences(name: String, mode: Int): SharedPreferences = prefs.getOrPut(name) { FakePrefs() }
    override fun getApplicationContext(): Context = this
}

private class FakePrefs : SharedPreferences, SharedPreferences.Editor {
    private val all = HashMap<String, Any?>()
    override fun getAll(): Map<String, *> = all
    override fun getString(key: String, def: String?) = all[key] as String? ?: def
    @Suppress("UNCHECKED_CAST")
    override fun getStringSet(key: String, def: Set<String>?) = all[key] as Set<String>? ?: def
    override fun getInt(key: String, def: Int) = all[key] as Int? ?: def
    override fun getLong(key: String, def: Long) = all[key] as Long? ?: def
    override fun getFloat(key: String, def: Float) = all[key] as Float? ?: def
    override fun getBoolean(key: String, def: Boolean) = all[key] as Boolean? ?: def
    override fun contains(key: String) = key in all
    override fun edit(): SharedPreferences.Editor = this
    override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    private fun put(key: String, value: Any?) = apply { all[key] = value }
    override fun putString(key: String, value: String?) = put(key, value)
    override fun putStringSet(key: String, value: Set<String>?) = put(key, value)
    override fun putInt(key: String, value: Int) = put(key, value)
    override fun putLong(key: String, value: Long) = put(key, value)
    override fun putFloat(key: String, value: Float) = put(key, value)
    override fun putBoolean(key: String, value: Boolean) = put(key, value)
    override fun remove(key: String) = apply { all.remove(key) }
    override fun clear() = apply { all.clear() }
    override fun commit() = true
    override fun apply() {}
}
