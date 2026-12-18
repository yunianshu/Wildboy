import importlib.util
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("rollback", ROOT / "deploy/prepare-rollback-jar.py")
rollback = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rollback)
SHELL = os.getenv("WILDBOY_TEST_SHELL") or shutil.which("sh")


class RollbackArtifactTest(unittest.TestCase):
    def test_v44_archive_keeps_original_contents_and_gains_exact_migrations(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result = (Path(directory) / name for name in ("old.jar", "new.jar", "rollback.jar"))
            library = "BOOT-INF/lib/example.jar"
            with ZipFile(old, "w") as jar:
                jar.writestr(library, b"nested library", compress_type=ZIP_STORED)
                jar.writestr(rollback.EARLY_BIRD, b"old schema")
            with ZipFile(new, "w") as jar:
                for entry in (*rollback.BACKFILL, rollback.STRATEGY):
                    jar.writestr(entry, entry.encode())
            original = old.read_bytes()
            self.assertTrue(rollback.prepare(old, new, result))
            self.assertEqual(old.read_bytes(), original)
            with ZipFile(result) as jar:
                self.assertEqual(jar.testzip(), None)
                self.assertEqual(jar.getinfo(library).compress_type, ZIP_STORED)
                self.assertEqual(jar.read(library), b"nested library")
                for entry in (*rollback.BACKFILL, rollback.STRATEGY):
                    self.assertEqual(jar.read(entry), entry.encode())
            self.assertFalse(rollback.prepare(result, new, Path(directory) / "unused.jar"))

    def test_v55_rollback_contains_exact_v56_without_changing_old_code(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result = (Path(directory) / name for name in ("old.jar", "new.jar", "rollback.jar"))
            with ZipFile(old, "w") as jar:
                jar.writestr(rollback.PICKUP, b"previous migration")
                jar.writestr("BOOT-INF/classes/app.class", b"previous code")
            with ZipFile(new, "w") as jar:
                jar.writestr(rollback.COLOR_IMAGES, b"exact additive migration")
            self.assertTrue(rollback.prepare(old, new, result))
            with ZipFile(result) as jar:
                self.assertEqual(jar.read(rollback.COLOR_IMAGES), b"exact additive migration")
                self.assertEqual(jar.read("BOOT-INF/classes/app.class"), b"previous code")
            self.assertFalse(rollback.prepare(result, new, Path(directory) / "unused.jar"))


    def test_v58_rollback_keeps_archive_aware_code_and_adds_notice_schema(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result = (Path(directory) / name for name in ("old.jar", "new.jar", "rollback.jar"))
            with ZipFile(old, "w") as jar:
                jar.writestr(rollback.ATTENDEE_LAYOUT, b"current schema")
                jar.writestr("BOOT-INF/classes/AuthService.class", b"archive-aware previous code")
            with ZipFile(new, "w") as jar:
                jar.writestr(rollback.NEW_ACTIVITY_NOTICE, b"exact new activity notice migration")
            self.assertTrue(rollback.prepare(old, new, result))
            with ZipFile(result) as jar:
                self.assertEqual(jar.read(rollback.NEW_ACTIVITY_NOTICE), b"exact new activity notice migration")
                self.assertEqual(jar.read("BOOT-INF/classes/AuthService.class"), b"archive-aware previous code")
            self.assertFalse(rollback.prepare(result, new, Path(directory) / "unused.jar"))


    def test_v60_rollback_preserves_previous_code_and_validates_v61(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result = (Path(directory) / name for name in ("old.jar", "new.jar", "rollback.jar"))
            with ZipFile(old, "w") as jar:
                jar.writestr(rollback.AVATAR_REMINDER, b"v60")
                jar.writestr("BOOT-INF/classes/AuthService.class", b"existing auth")
            with ZipFile(new, "w") as jar:
                jar.writestr(rollback.SESSION_RENEWAL, b"exact migration")
            self.assertTrue(rollback.prepare(old, new, result))
            with ZipFile(result) as jar:
                self.assertEqual(jar.read(rollback.SESSION_RENEWAL), b"exact migration")
                self.assertEqual(jar.read("BOOT-INF/classes/AuthService.class"), b"existing auth")
            self.assertFalse(rollback.prepare(result, new, old))
            with ZipFile(new, "w") as jar:
                jar.writestr(rollback.SESSION_RENEWAL, b"changed migration")
            with self.assertRaises(ValueError):
                rollback.prepare(result, new, old)


    def test_v61_rollback_preserves_code_and_validates_v62_and_v63(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result = (Path(directory) / name for name in ("old.jar", "new.jar", "rollback.jar"))
            entries = (rollback.ACTIVITY_APPEND, rollback.LEADER_PRICING, rollback.APPEND_FINGERPRINT, rollback.PRODUCT_VARIANTS, rollback.PRODUCT_ARCHIVE, rollback.PRODUCT_DEFAULT_VARIANT, rollback.PRODUCT_SALES_LOOKUP)
            with ZipFile(old, "w") as jar:
                jar.writestr(rollback.SESSION_RENEWAL, b"v61")
                jar.writestr("BOOT-INF/classes/ActivityService.class", b"v61 API")
            with ZipFile(new, "w") as jar:
                for entry in entries:
                    jar.writestr(entry, entry.encode())
            self.assertTrue(rollback.prepare(old, new, result))
            with ZipFile(result) as jar:
                self.assertEqual(jar.read("BOOT-INF/classes/ActivityService.class"), b"v61 API")
                for entry in entries:
                    self.assertEqual(jar.read(entry), entry.encode())
            self.assertFalse(rollback.prepare(result, new, old))

    def test_v68_rollback_carries_exact_v69_and_v70_and_rejects_a_downgrade_missing_them(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result, rejected = (Path(directory) / name for name in (
                "old.jar", "new.jar", "rollback.jar", "rejected.jar",
            ))
            library = "BOOT-INF/lib/example.jar"
            with ZipFile(old, "w") as jar:
                jar.writestr(rollback.SESSION_RENEWAL, b"v61")
                jar.writestr(rollback.PRODUCT_SALES_LOOKUP, b"v68")
                jar.writestr(library, b"nested library", compress_type=ZIP_STORED)
                jar.writestr("BOOT-INF/classes/ShopService.class", b"previous code")
            before = old.read_bytes()
            scripts = {
                rollback.PRODUCT_SIZES_AND_GALLERY: b"exact expanded size checks\n",
                rollback.HOME_DISPLAY_COUNTS: b"exact compatible JSON update\n",
            }
            with ZipFile(new, "w") as jar:
                for name, data in scripts.items():
                    jar.writestr(name, data)
            self.assertTrue(rollback.prepare(old, new, result))
            self.assertEqual(old.read_bytes(), before)
            with ZipFile(result) as jar:
                self.assertIsNone(jar.testzip())
                self.assertEqual(jar.getinfo(library).compress_type, ZIP_STORED)
                self.assertEqual(jar.read("BOOT-INF/classes/ShopService.class"), b"previous code")
                for name, data in scripts.items():
                    self.assertEqual(jar.read(name), data)
            self.assertFalse(rollback.prepare(result, new, rejected))
            with ZipFile(new, "w") as jar:
                jar.writestr(rollback.PRODUCT_SIZES_AND_GALLERY, scripts[rollback.PRODUCT_SIZES_AND_GALLERY])
            with self.assertRaisesRegex(ValueError, "V70"):
                rollback.prepare(result, new, rejected)
            self.assertFalse(rejected.exists())

    def test_v72_rollback_contains_exact_activity_route_migration_and_preserves_code(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new, result, rejected = (
                Path(directory) / name for name in ("old.jar", "new.jar", "rollback.jar", "rejected.jar")
            )
            old_class = "BOOT-INF/classes/com/wildboy/ContentService.class"
            migration = rollback.ACTIVITY_ROUTE_ARTICLE
            exact_sql = b"ALTER TABLE rich_content ADD COLUMN route_article_url VARCHAR(2048);\n"
            with ZipFile(old, "w") as jar:
                jar.writestr(rollback.WECHAT_IMPORT_AI_SETTINGS, b"v72")
                jar.writestr(old_class, b"previous code")
            before = old.read_bytes()
            with ZipFile(new, "w") as jar:
                jar.writestr(migration, exact_sql)
                jar.writestr(old_class, b"candidate code")
            self.assertTrue(rollback.prepare(old, new, result))
            self.assertEqual(old.read_bytes(), before)
            with ZipFile(result) as jar:
                self.assertIsNone(jar.testzip())
                self.assertEqual(jar.read(old_class), b"previous code")
                self.assertEqual(jar.read(migration), exact_sql)
            self.assertFalse(rollback.prepare(result, new, rejected))
            with ZipFile(new, "w") as jar:
                jar.writestr(migration, exact_sql.replace(b"\n", b"\r\n"))
            self.assertFalse(rollback.prepare(result, new, rejected))
            with ZipFile(result) as jar:
                self.assertEqual(jar.read(migration), exact_sql)
            with ZipFile(new, "w") as jar:
                jar.writestr(migration, b"changed sql")
            with self.assertRaisesRegex(ValueError, "V73"):
                rollback.prepare(result, new, rejected)
            self.assertFalse(rejected.exists())


@unittest.skipUnless(SHELL, "a POSIX shell is required")
class HttpsReleaseTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.bin = self.folder / "bin"
        self.bin.mkdir()
        self.stage = self.folder / "nginx-stage.conf"
        self.stage.write_text('''server {
    server_name api.wildboy.com.cn;
    ssl_certificate /mounted/api/cert.pem;
    ssl_certificate_key /mounted/api/key.pem;
}
server {
    server_name www.wildboy.com.cn;
    ssl_certificate /mounted/www/cert.pem;
    ssl_certificate_key /mounted/www/key.pem;
}
''', encoding="utf-8")
        self.original = self.stage.read_bytes()
        self.env = {
            **os.environ,
            "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
            "FIXTURE_BIN": self.bin.as_posix(),
            "FIXTURE_STAGE": self.stage.as_posix(),
            "FIXTURE_RELOADED": (self.folder / "reloaded").as_posix(),
            "TMPDIR": self.folder.as_posix(),
        }
        self.executable("flock", "exit 0")
        self.executable("nginx", '''[ "$1" = -t ] && [ "$2" = -c ]
test -s "$3"
test "$(grep -c 'client_max_body_size 32m;' "$3")" -eq 2
grep -q /mounted/www/key.pem "$3"
test "${FIXTURE_FAIL_TEST:-0}" -eq 0''')
        self.executable("docker", '''case "$1" in
inspect)
  if [ "$2" = --format ]; then
    printf '%s /etc/nginx/conf.d/default.conf\n' "$FIXTURE_STAGE"
  fi
  ;;
exec)
  if [ "$2" = -i ]; then
    shift 3
    "$@"
  elif [ "$4" = -s ]; then
    if [ "${FIXTURE_FAIL_RELOAD:-0}" = 1 ] && [ ! -f "$FIXTURE_RELOADED" ]; then
      touch "$FIXTURE_RELOADED"
      exit 1
    fi
    touch "$FIXTURE_RELOADED"
  fi
  ;;
esac''')

    def executable(self, name, contents):
        target = self.bin / name
        target.write_text("#!/bin/sh\nset -eu\n" + contents + "\n", encoding="utf-8", newline="\n")
        target.chmod(0o755)

    def run_script(self, name, *args, **environment):
        launch = 'PATH="$FIXTURE_BIN:$PATH"; export PATH; . "$0"'
        return subprocess.run([SHELL, "-c", launch, "deploy/" + name, *args], cwd=ROOT,
                              env={**self.env, **environment}, capture_output=True, text=True, timeout=30)

    def test_refreshes_bound_https_config_and_preserves_certificate_paths(self):
        inode = self.stage.stat().st_ino
        result = self.run_script("reload-https-nginx.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stage.stat().st_ino, inode)
        updated = self.stage.read_text(encoding="utf-8")
        self.assertEqual(updated.count("client_max_body_size 32m;"), 2)
        self.assertIn("/mounted/api/cert.pem", updated)
        self.assertTrue((self.folder / "reloaded").exists())

    def test_never_replaces_the_active_config_if_the_candidate_is_invalid(self):
        result = self.run_script("reload-https-nginx.sh", FIXTURE_FAIL_TEST="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.stage.read_bytes(), self.original)

    def test_restores_the_active_config_after_a_reload_failure(self):
        result = self.run_script("reload-https-nginx.sh", FIXTURE_FAIL_RELOAD="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.stage.read_bytes(), self.original)

    def test_public_smoke_check_rejects_a_gateway_still_using_6_mib(self):
        requests = []

        class FakeGateway(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            status = 413

            def do_POST(self):
                size = int(self.headers.get("Content-Length",0))
                requests.append((self.path, len(self.rfile.read(size))))
                self.send_response(self.status)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1",0), FakeGateway) as gateway:
            worker = threading.Thread(target=gateway.serve_forever, daemon=True)
            worker.start()
            try:
                base = f"http://127.0.0.1:{gateway.server_port}"
                result = self.run_script("verify-video-ingress.sh", base, NO_PROXY="127.0.0.1")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("returned 413", result.stderr)
                FakeGateway.status = 401
                result = self.run_script("verify-video-ingress.sh", base, NO_PROXY="127.0.0.1")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(requests, [("/api/v1/admin/media/video", 7*1024*1024)] * 2)
            finally:
                gateway.shutdown()
                worker.join(timeout=10)


if __name__ == "__main__":
    unittest.main()
