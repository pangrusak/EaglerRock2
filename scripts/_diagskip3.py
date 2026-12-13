import re
data = open("build/android/translated/wasm-functions-manifest.json", "rb").read().decode(errors="replace")
for name in ["OSSL_PARAM_get_int64", "OSSL_PARAM_get_uint64", "OSSL_PARAM_get_long",
             "OSSL_PARAM_get_int", "OSSL_PARAM_get_uint", "OSSL_PARAM_get_double",
             "OSSL_PARAM_get_utf8_string", "OSSL_PARAM_locate_const"]:
    m = re.search(r'"name": "' + name + r'".\{0,2\}[^}]*\}', data)
    print(name, "->", m.group(0)[:400] if m else "NOT FOUND")
    print()
