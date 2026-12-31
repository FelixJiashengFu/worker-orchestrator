#!/usr/bin/env bash
set -eu
adb install dist/*.apk
adb shell am start -W -n io.github.felixjiashengfu.orchestrator/.PhoneActivity --ez self_test true
for ((i=0; i<60; i++)); do
  if adb logcat -d -s OrchestratorTest:I | grep -F 'WebRTC ready = true'; then
    exit 0
  fi
  sleep 1
done
adb logcat -d -s AndroidRuntime:E OrchestratorTest:I chromium:E
exit 1
