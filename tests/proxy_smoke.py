"""Exercise the shipped nginx location and Node production settings on a disposable volume."""
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import sqlite3
import ssl
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def stop_node(proc):
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
    proc.wait(timeout=5)


def start_node(env):
    proc = subprocess.Popen(["npm", "start"], env=env, cwd=ROOT, start_new_session=True)
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("Node exited during startup")
            try:
                with socket.create_connection(("127.0.0.1", int(env["PORT"])), timeout=0.2):
                    return proc
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("Node startup timed out")
    except BaseException:
        stop_node(proc)
        raise


def run():
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        database = work / "persistent.sqlite"
        secure_port, node_port = port(), port()
        env = dict(os.environ, NODE_ENV="production", HOST="127.0.0.1", PORT=str(node_port),
                   NEXTUNE_DB=str(database), NEXTUNE_TRUSTED_PROXIES="127.0.0.1")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                        "-out", "public.pem", "-keyout", "private.pem"], cwd=work, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        location = (ROOT / "deploy/nginx-location.conf").read_text().replace(":8000;", f":{node_port};")
        (work / "nginx.conf").write_text(f"""
            daemon off; pid {work}/nginx.pid; error_log stderr warn;
            events {{}}
            http {{
                access_log off;
                client_body_temp_path {work}/body;
                proxy_temp_path {work}/proxy;
                fastcgi_temp_path {work}/fastcgi;
                uwsgi_temp_path {work}/uwsgi;
                scgi_temp_path {work}/scgi;
                server {{
                    listen 127.0.0.1:{secure_port} ssl;
                    ssl_certificate {work}/public.pem;
                    ssl_certificate_key {work}/private.pem;
                    {location}
                }}
            }}
        """)
        context = ssl.create_default_context(cafile=str(work / "public.pem"))
        origin = f"https://localhost:{secure_port}"

        def request(path, body=None, cookie="", request_origin=origin):
            conn = http.client.HTTPSConnection("localhost", secure_port, context=context, timeout=5)
            try:
                conn.request("GET" if body is None else "POST", "/api/" + path,
                             None if body is None else json.dumps(body),
                             {"X-Nextune": "1", "Content-Type": "application/json",
                              "Cookie": cookie, "Origin": request_origin, "X-Real-IP": "192.0.2.9"})
                res = conn.getresponse()
                return res.status, res.getheader("Set-Cookie", ""), json.loads(res.read())
            finally:
                conn.close()

        node = start_node(env)
        proxy = None
        try:
            proxy = subprocess.Popen(["nginx", "-p", tmp, "-c", str(work / "nginx.conf")])
            for _ in range(100):
                try:
                    if request("identity")[0] == 200:
                        break
                except OSError:
                    time.sleep(0.05)
            details = {"email": "operator@example.org", "name": "Operator", "password": "local fixture password"}
            assert request("signup", details, request_origin="https://elsewhere.example")[0] == 403
            status, header, account = request("signup", details)
            assert status == 200 and all(item in header for item in ("__Host-nextune=", "Secure", "HttpOnly", "SameSite=Lax"))
            cookie = header.split(";")[0]
            user_id = account["user"]["id"]
            assert request("library", {"type": "mood", "mood": "joy", "userId": user_id}, cookie)[0] == 200
            stop_node(node)
            node = start_node(env)
            assert request("export", cookie=cookie)[2]["library"]["moods"][0]["mood"] == "joy"
            for command in ("grant-admin", "revoke-admin"):
                subprocess.run(["node", "server.js", command, details["email"]], cwd=ROOT, env=env, check=True)
                assert request("identity", cookie=cookie)[2]["id"] is None
                cookie = request("login", details)[1].split(";")[0]
                expected = 200 if command == "grant-admin" else 403
                assert request("admin/overview", cookie=cookie)[0] == expected
            with sqlite3.connect(database) as db:
                db.execute("UPDATE sessions SET expires=0")
            assert request("export", cookie=cookie)[0] == 401
            print("TLS, nginx origin enforcement, persistent SQLite restart, role changes and expiry passed.")
        finally:
            if proxy is not None:
                proxy.terminate()
                proxy.wait(timeout=5)
            stop_node(node)


if __name__ == "__main__":
    run()
