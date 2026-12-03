# Device test plan (not executed; needs separate owner approval to install)
1. Install the debug APK on a secondary test phone. Do not use the owner's main phone until approved.
2. Open the app. Capture is OFF. Turn it ON. Grant Notification access from the system screen.
3. From another number send: one direct message, one group message, one WhatsApp Business message, one long message, one photo, a repeat of the same text, a message from an excluded chat.
4. Check: items appear once; group and Business are labelled; excluded chat absent; photo marked as media; summaries and drafts are in the message language.
5. Turn notification content hidden on the lock screen (or hide sensitive content) and repeat: nothing should be stored for hidden items.
6. Press STOP NOW and send a message: nothing is stored.
7. Delete history: log file removed; list empty.
8. Revoke Notification access in system settings: Home shows "NOT granted"; nothing is captured.
9. Verify in system settings that the app lists no other permissions.
