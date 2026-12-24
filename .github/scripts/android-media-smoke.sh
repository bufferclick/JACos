#!/bin/sh
set -eu

report_failure() {
  message=$(printf '%s' "$1" | tr '\r\n' '  ' | sed 's/%/%25/g; s/::/%3A%3A/g' | cut -c1-3500)
  printf '%s\n' "$1" >&2
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '\n### Android media smoke failure\n\n```text\n%s\n```\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
  printf '::error title=Android media smoke failed::%s\n' "$message"
}

expected=$(awk '{print $1}' dist/android/JACos-android-debug.sha256)
actual=$(sha256sum test-apk/JACos-android-debug.apk | awk '{print $1}')
if [ "$expected" != "$actual" ]; then
  report_failure 'Downloaded APK artifact SHA-256 does not match the build output.'
  exit 1
fi

install_output=$(adb install -r test-apk/JACos-android-debug.apk 2>&1) || {
  install_status=$?
  report_failure "Could not install uploaded JACos APK (exit $install_status): $install_output"
  exit "$install_status"
}
printf '%s\n' "$install_output"

test_install_output=$(adb install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk 2>&1) || {
  install_status=$?
  report_failure "Could not install Android instrumentation APK (exit $install_status): $test_install_output"
  exit "$install_status"
}
printf '%s\n' "$test_install_output"

output=$(adb shell am instrument -w com.bufferclick.jacos.test/androidx.test.runner.AndroidJUnitRunner 2>&1) || {
  test_status=$?
  report_failure "Android instrumentation command failed (exit $test_status): $output"
  exit "$test_status"
}
printf '%s\n' "$output"
if ! printf '%s\n' "$output" | grep -Eq 'OK \([1-9][0-9]* tests?\)'; then
  report_failure "Android media instrumentation did not report a passing test: $output"
  exit 1
fi
