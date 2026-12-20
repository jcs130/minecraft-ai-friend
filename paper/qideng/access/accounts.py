"""Provision local login only for fresh tests or an empty, stopped instance."""
import hashlib
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build import build, fetch

AUTH = "AuthMe-6.0.1-Paper.jar"
PACKETS = "packetevents-spigot-2.15.1.jar"
POLICY = """DataSource:
    backend: SQLITE
settings:
    sessions:
        enabled: false
    messagesLanguage: zhcn
    perPlayerLocale: false
    serverName: QidengCity
    restrictions:
        allowChat: false
        hideChat: true
        allowCommands:
        - /login
        - /l
        - /register
        - /reg
        maxRegPerIp: 16
        maxLoginPerIp: 16
        maxJoinPerIp: 16
        ForceSingleSession: true
        kickOnWrongPassword: true
        allowMovement: false
        allowedMovementRadius: 0
        loginTimeout: 90
        registerTimeout: 120
        ProtectInventoryBeforeLogIn: true
        DenyTabCompleteBeforeLogin: true
        displayOtherAccounts: false
    security:
        minPasswordLength: 8
        passwordMaxLength: 64
        passwordHash: BCRYPT
    registration:
        enabled: true
        force: true
        type: PASSWORD
        secondArg: CONFIRMATION
        dialog:
            preJoin:
                enable: false
            postJoin:
                enable: false
    useWelcomeMessage: false
    delayJoinMessage: true
    removeUnloggedLeaveMessage: true
    preventOtherCase: true
    enablePremium: false
Protection:
    geoIpDatabase:
        enabled: false
    enableAntiBot: true
    quickCommands:
        denyCommandsBeforeMilliseconds: 0
Security:
    SQLProblem:
        stopServer: true
    console:
        logConsole: false
    captcha:
        useCaptcha: false
    tempban:
        enableTempban: true
        maxLoginTries: 6
        tempbanLength: 10
        minutesBeforeCounterReset: 10
"""


def artifacts(cache):
    auth = fetch(cache / AUTH,
                 "https://github.com/AuthMe/AuthMeReloaded/releases/download/6.0.1/" + AUTH,
                 "7704335e9e73a634d9d926344f77897f4c74f78f82453a59f5aa0f8d2722450a")
    packets = fetch(cache / PACKETS,
                    "https://cdn.modrinth.com/data/HYKaKraK/versions/qayhOCO2/" + PACKETS,
                    "7574f06ce5bbe2fc6c342c220465eeba4bae95b1aa9765d7ae2c636f370ddd53")
    return auth, packets, build("access", cache, [auth])


def provision(home, jars):
    plugins = home / "plugins"
    (plugins / "AuthMe").mkdir()
    (plugins / "AuthMe/config.yml").write_text(POLICY, "ascii")
    for jar in jars:
        shutil.copy(jar, plugins)
    (home / "access.sha256").write_text(hashlib.sha256(jars[-1].read_bytes()).hexdigest()+"\n", "ascii")
    for name in ("whitelist.json","ops.json"):
        (home / name).write_text("[]\n","ascii")
