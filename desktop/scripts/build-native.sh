#!/bin/sh
set -e
cd "$(dirname "$0")/.."
mkdir -p dist
TARGET=arm64-apple-macos26.0
xcrun clang -O2 -fobjc-arc -fobjc-arc-exceptions -target $TARGET -c native/Catch.m -o dist/Catch.o
xcrun swiftc -O -swift-version 5 -target $TARGET -import-objc-header native/Catch.h native/*.swift dist/Catch.o -o dist/hark-helper \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist
