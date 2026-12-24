#!/bin/sh
set -eu

expected=$(awk '{print $1}' dist/android/JACos-android-debug.sha256)
actual=$(sha256sum test-apk/JACos-android-debug.apk | awk '{print $1}')
if [ "$expected" != "$actual" ]; then
  echo 'Downloaded APK artifact SHA-256 does not match the build output.' >&2
  exit 1
fi

adb install -r test-apk/JACos-android-debug.apk
adb install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
output=$(adb shell am instrument -w com.bufferclick.jacos.test/androidx.test.runner.AndroidJUnitRunner 2>&1)
printf '%s\n' "$output"
printf '%s\n' "$output" | grep -Eq 'OK \([1-9][0-9]* tests?\)'
