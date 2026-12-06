//! Clears the webview's caches without signing the user out.
//!
//! Tauri's own `clear_all_browsing_data` also deletes cookies and local
//! storage, which would end the YouTube session, so this talks to WebKit
//! directly and removes only the cache types.

use tauri::WebviewWindow;

/// Starts clearing the HTTP disk cache, in-memory cache, fetch cache,
/// offline app cache and service workers. Cookies and local storage are
/// kept. Returns false where this isn't supported.
#[cfg(target_os = "macos")]
pub fn purge_caches(window: &WebviewWindow) -> bool {
    use block2::RcBlock;
    use objc2_foundation::{NSDate, NSSet};
    use objc2_web_kit::{
        WKWebView, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeFetchCache,
        WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeOfflineWebApplicationCache,
        WKWebsiteDataTypeServiceWorkerRegistrations,
    };

    window
        .with_webview(|webview| {
            // SAFETY: on macOS `inner()` is the live WKWebView, and this closure
            // runs on the main thread, where WebKit objects must be used.
            unsafe {
                let wk: &WKWebView = &*webview.inner().cast();
                let store = wk.configuration().websiteDataStore();
                let types = NSSet::from_slice(&[
                    WKWebsiteDataTypeDiskCache,
                    WKWebsiteDataTypeMemoryCache,
                    WKWebsiteDataTypeFetchCache,
                    WKWebsiteDataTypeOfflineWebApplicationCache,
                    WKWebsiteDataTypeServiceWorkerRegistrations,
                ]);
                let done = RcBlock::new(|| {});
                store.removeDataOfTypes_modifiedSince_completionHandler(
                    &types,
                    &NSDate::distantPast(),
                    &done,
                );
            }
        })
        .is_ok()
}

#[cfg(not(target_os = "macos"))]
pub fn purge_caches(_window: &WebviewWindow) -> bool {
    false
}
