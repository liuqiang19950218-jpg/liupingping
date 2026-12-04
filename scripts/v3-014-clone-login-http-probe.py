"""Isolated clone-only HTTP probe; reads credentials only on the clone host."""
import http.cookiejar
import json
import pathlib
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8032"
PASSWORDS = pathlib.Path("/home/liupp/.config/quarterly-recon-v3-clone/account-passwords.json")


def request(opener, path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json", "Origin": BASE})
    try:
        with opener.open(req, timeout=15) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


def main():
    passwords = json.loads(PASSWORDS.read_text())
    results = []
    for account_id, password in sorted(passwords.items()):
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        status, body = request(opener, "/api/auth/login", "POST", {"accountId": account_id, "password": password})
        me_status, _ = request(opener, "/api/auth/me") if status == 200 else (None, None)
        logout_status, _ = request(opener, "/api/auth/me", "DELETE") if status == 200 else (None, None)
        results.append({"account": account_id, "login": status, "me": me_status, "logout": logout_status,
                        "cookie_set": bool(jar), "error_code": None if status == 200 else body[:100]})
    wrong_status, _ = request(urllib.request.build_opener(), "/api/auth/login", "POST",
                              {"accountId": "ADMIN", "password": "definitely-not-the-password"})
    print(json.dumps({"database": "quarterly_recon_v3_clone", "port": 8032,
                      "results": results, "wrong_password_status": wrong_status}, ensure_ascii=False, indent=2))
    if len(results) != 15 or any(x["login"] != 200 or x["me"] != 200 or x["logout"] != 200 for x in results) or wrong_status != 401:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
