#!/bin/sh
# Starts Metro, waits until it answers, then builds and opens the app.
#
# react-native-macos's `run-macos` doesn't start Metro: it leaves that to a
# "Start Packager" build phase this project doesn't have. And the app looks
# for Metro once, at launch: if Metro isn't up yet it shows "No script URL
# provided" until a reload. So Metro starts first, here.
set -eu

# Both `react-native start` and `run-macos` read the port from here, and
# React-Core is built with it (RCT_METRO_PORT in its preprocessor flags).
# 8090 lets this Metro run next to Expo's on 8081.
export RCT_METRO_PORT=8090

react-native start --port "$RCT_METRO_PORT" &
metro=$!
trap 'kill "$metro" 2>/dev/null' EXIT INT TERM

until curl -sf "http://localhost:$RCT_METRO_PORT/status" >/dev/null; do
  kill -0 "$metro" 2>/dev/null || exit 1
  sleep 1
done

react-native run-macos --port "$RCT_METRO_PORT" --no-packager

# Keep Metro in the foreground; Ctrl+C stops it.
wait "$metro"
