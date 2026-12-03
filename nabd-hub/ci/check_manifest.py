import re, sys
LISTENER = ".NabdListenerService"
NLS_PERM = "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"
NLS_ACTION = "android.service.notification.NotificationListenerService"
BAD = re.compile(r"accessib|flowautomation", re.I)

class El:
    def __init__(self, tag, depth, parent):
        self.tag, self.depth, self.parent, self.attrs, self.kids = tag, depth, parent, {}, []

root = El("root", -1, None)
cur = root
for line in open(sys.argv[1], encoding="utf-8"):
    m = re.match(r"^(\s*)E: (\S+)", line)
    if m:
        d = len(m.group(1))
        while cur.depth >= d:
            cur = cur.parent
        e = El(m.group(2), d, cur)
        cur.kids.append(e)
        cur = e
        continue
    m = re.match(r'^(\s*)A: ([^\s(=]+)(?:\(0x[0-9a-fA-F]+\))?=(?:"((?:[^"\\]|\\.)*)"|.*)', line)
    if m:
        d = len(m.group(1))
        p = cur
        while p.depth >= d:
            p = p.parent
        p.attrs[m.group(2)] = m.group(3)

def walk(e):
    yield e
    for k in e.kids:
        yield from walk(k)

def actions(svc):
    return [a.attrs.get("android:name") for f in svc.kids if f.tag == "intent-filter"
            for a in f.kids if a.tag == "action"]

errors = []
manifests = [k for k in root.kids if k.tag == "manifest"]
if len(manifests) != 1:
    sys.exit("FAIL: manifest element not found")
apps = [k for k in manifests[0].kids if k.tag == "application"]
if len(apps) != 1:
    sys.exit("FAIL: application element not found")
comps = [k for k in apps[0].kids if k.tag in ("service", "activity", "receiver", "provider", "activity-alias")]
services = [k for k in comps if k.tag == "service"]

listeners = [s for s in services if (s.attrs.get("android:name") or "").endswith(LISTENER)]
if len(listeners) != 1:
    errors.append("expected exactly 1 service named *%s, found %d" % (LISTENER, len(listeners)))
else:
    s = listeners[0]
    if s.attrs.get("android:permission") != NLS_PERM:
        errors.append("listener service permission is %r, expected %s" % (s.attrs.get("android:permission"), NLS_PERM))
    if NLS_ACTION not in actions(s):
        errors.append("listener service has no intent-filter action %s" % NLS_ACTION)
for s in services:
    if NLS_ACTION in actions(s) and s not in listeners:
        errors.append("unexpected extra NotificationListenerService: %s" % s.attrs.get("android:name"))

for e in walk(manifests[0]):
    name = e.attrs.get("android:name") or ""
    if e.tag in ("service", "activity", "receiver", "provider", "activity-alias") and BAD.search(name):
        errors.append("forbidden component %s %s" % (e.tag, name))
    if e.tag == "action" and BAD.search(name):
        errors.append("forbidden intent action %s" % name)
    if "ACCESSIBILITY" in (e.attrs.get("android:permission") or "").upper():
        errors.append("component %s bound to an accessibility permission" % name)
    if e.tag in ("uses-permission", "uses-permission-sdk-23") and BAD.search(name):
        errors.append("forbidden uses-permission %s" % name)

if errors:
    for x in errors:
        print("MANIFEST CHECK FAIL: " + x)
    sys.exit(1)
l = listeners[0]
print("MANIFEST CHECK OK: service %s permission=%s action=%s; no accessibility/FlowAutomation component" %
      (l.attrs.get("android:name"), l.attrs.get("android:permission"), NLS_ACTION))
