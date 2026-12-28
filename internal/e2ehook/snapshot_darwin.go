//go:build darwin && e2e && !headless

package e2ehook

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

extern void kubiklesSnapshotDone(uintptr_t, char *, int);

static WKWebView *findWebView(NSView *view) {
    if ([view isKindOfClass:WKWebView.class]) return (WKWebView *)view;
    for (NSView *child in view.subviews) {
        WKWebView *web = findWebView(child);
        if (web) return web;
    }
    return nil;
}

// Local NSEvents go only to the test window's own webview. Never move the
// system pointer, post global events, or dispatch onto a titlebar button.
static void webPointer(double x, double y, int click) {
    dispatch_async(dispatch_get_main_queue(), ^{
        for (NSWindow *window in NSApp.windows) {
            WKWebView *web = findWebView(window.contentView);
            if (!web || !window.visible) continue;
            NSPoint local = NSMakePoint(x, web.isFlipped ? y : NSHeight(web.bounds) - y);
            if (!NSPointInRect(local, web.visibleRect)) return;
            NSPoint p = [web convertPoint:local toView:nil];
            NSView *target = [window.contentView.superview hitTest:p];
            if (![target isDescendantOf:web]) return;
            NSEvent *(^event)(NSEventType) = ^(NSEventType type) {
                return [NSEvent mouseEventWithType:type location:p modifierFlags:0
                    timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
                    context:nil eventNumber:0 clickCount:type == NSEventTypeMouseMoved ? 0 : 1
                    pressure:type == NSEventTypeLeftMouseDown ? 1.0 : 0.0];
            };
            // WebKit registers a tracking area for pointer movement. Send the
            // local event to its owner without moving the physical cursor.
            NSEvent *move = event(NSEventTypeMouseMoved);
            BOOL delivered = NO;
            for (NSTrackingArea *area in web.trackingAreas) {
                if (!(area.options & NSTrackingMouseMoved)) continue;
                if (!(area.options & NSTrackingInVisibleRect) && !NSPointInRect(local, area.rect)) continue;
                if (![area.owner respondsToSelector:@selector(mouseMoved:)]) continue;
                [area.owner mouseMoved:move];
                delivered = YES;
            }
            if (!delivered) [window sendEvent:move];
            if (click) {
                [window sendEvent:event(NSEventTypeLeftMouseDown)];
                [window sendEvent:event(NSEventTypeLeftMouseUp)];
            }
            return;
        }
    });
}

// NSWindow buttons live above the webview. Report their actual rectangles
// in the same top-left coordinate system as getBoundingClientRect().
static void captureWebView(uintptr_t handle) {
    dispatch_async(dispatch_get_main_queue(), ^{
        for (NSWindow *window in NSApp.windows) {
            WKWebView *web = findWebView(window.contentView);
            if (!web) continue;
            NSMutableArray *buttons = [NSMutableArray array];
            for (int i = NSWindowCloseButton; i <= NSWindowZoomButton; i++) {
                NSButton *button = [window standardWindowButton:i];
                if (!button || button.isHiddenOrHasHiddenAncestor) continue;
                NSRect rect = [web convertRect:button.bounds fromView:button];
                CGFloat top = web.isFlipped ? NSMinY(rect) : NSHeight(web.bounds) - NSMaxY(rect);
                [buttons addObject:@{@"x": @(NSMinX(rect)), @"y": @(top),
                                     @"width": @(NSWidth(rect)), @"height": @(NSHeight(rect))}];
            }
            [web takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
                NSBitmapImageRep *rep = image ? [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation] : nil;
                NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                if (!png) { kubiklesSnapshotDone(handle, NULL, 0); return; }
                NSDictionary *frame = @{
                    @"buttons": buttons, @"scale": @(window.backingScaleFactor),
                    @"width": @(NSWidth(web.bounds)), @"height": @(NSHeight(web.bounds)),
                    @"png": [png base64EncodedStringWithOptions:0]
                };
                NSData *json = [NSJSONSerialization dataWithJSONObject:frame options:0 error:nil];
                kubiklesSnapshotDone(handle, (char *)json.bytes, (int)json.length);
            }];
            return;
        }
        kubiklesSnapshotDone(handle, NULL, 0);
    });
}
*/
import "C"

import (
	"errors"
	"runtime/cgo"
	"time"
	"unsafe"
)

func init() {
	pointer = func(x, y float64, click bool) {
		var press C.int
		if click {
			press = 1
		}
		C.webPointer(C.double(x), C.double(y), press)
	}
	snapshot = func() ([]byte, error) {
		result := make(chan []byte, 1)
		C.captureWebView(C.uintptr_t(cgo.NewHandle(result)))
		select {
		case data := <-result:
			if len(data) == 0 {
				return nil, errors.New("no WKWebView image available")
			}
			return data, nil
		case <-time.After(10 * time.Second):
			return nil, errors.New("WKWebView snapshot timed out")
		}
	}
}

// The completion handler owns the handle, even if WebKit replies after the timeout.
//
//export kubiklesSnapshotDone
func kubiklesSnapshotDone(id C.uintptr_t, data *C.char, size C.int) {
	handle := cgo.Handle(id)
	defer handle.Delete()
	handle.Value().(chan []byte) <- C.GoBytes(unsafe.Pointer(data), size)
}
