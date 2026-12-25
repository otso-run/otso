# Writes when the app was built (seconds since 1970) for Settings. CMakeLists.txt runs it on every build.
string(TIMESTAMP now "%s" UTC)
file(WRITE "${OUT}" "#define OTSO_BUILT_AT ${now}LL\n")
