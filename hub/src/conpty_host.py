"""One terminal session of the hub on Windows: a program in a pseudoconsole, and a small control on loopback.

Windows has no tmux. This host stands in for one tmux session: it starts a program (a chat's claude) in a
pseudoconsole (ConPTY), keeps it running when the hub stops, types what the hub sends into it and gives back what its
screen shows. The hub starts one host for each chat (hub/src/conpty.ts).

    python conpty_host.py <state file>        the launch, as JSON, on the standard input

The launch is `{"cwd", "argv", "env", "columns", "rows"}`. It may hold a chat's secret, so it comes on the standard
input and its variables reach the program in its environment: nothing of it is on a command line. Once the program
runs, the host writes the state file, `{"pid", "port", "token"}`, and answers on 127.0.0.1:<port> to the requests
that carry the token (`x-token`):

    GET  /ping      {"running": true}
    GET  /screen    what the screen shows, as text: one line for each row
    POST /write     {"text": "...", "paste": false}: types the text; a paste goes in brackets where the program asked
    POST /kill      ends the program, and the host with it

The program runs under `conpty_host.py --run`, which tells when it exited with an error and holds the screen for two
minutes, as the hub's launcher does in tmux. The host ends when that does, and removes its state file.

Standard library only: the Win32 calls go through ctypes.
"""

import ctypes
import json
import os
import secrets
import signal
import subprocess
import sys
import threading
import time
from ctypes import wintypes as wt
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if sys.platform != "win32":
    raise SystemExit("conpty_host.py runs on Windows only: elsewhere the hub's terminals are tmux sessions")

k32 = ctypes.WinDLL("kernel32", use_last_error=True)

PSEUDOCONSOLE = 0x00020016
EXTENDED_STARTUPINFO_PRESENT = 0x00080000
CREATE_UNICODE_ENVIRONMENT = 0x00000400
CREATE_SUSPENDED = 0x00000004
STARTF_USESTDHANDLES = 0x00000100
EXTENDED_LIMITS = 9
KILL_ON_JOB_CLOSE = 0x00002000
BREAKAWAY_OK = 0x00000800
WAIT_OBJECT_0 = 0
GENERIC_READ_WRITE = 0xC0000000
SHARE_READ_WRITE = 0x00000003
OPEN_EXISTING = 3
INVALID_HANDLE = wt.HANDLE(-1).value

BRACKETS_ON = b"\x1b[?2004h"
BRACKETS_OFF = b"\x1b[?2004l"
SHOWN_AFTER_AN_ERROR_SECONDS = 120


class COORD(ctypes.Structure):
    _fields_ = (("X", wt.SHORT), ("Y", wt.SHORT))


class SMALL_RECT(ctypes.Structure):
    _fields_ = (("Left", wt.SHORT), ("Top", wt.SHORT), ("Right", wt.SHORT), ("Bottom", wt.SHORT))


class CONSOLE_SCREEN_BUFFER_INFO(ctypes.Structure):
    _fields_ = (
        ("dwSize", COORD),
        ("dwCursorPosition", COORD),
        ("wAttributes", wt.WORD),
        ("srWindow", SMALL_RECT),
        ("dwMaximumWindowSize", COORD),
    )


class STARTUPINFOW(ctypes.Structure):
    _fields_ = (
        ("cb", wt.DWORD),
        ("lpReserved", wt.LPWSTR),
        ("lpDesktop", wt.LPWSTR),
        ("lpTitle", wt.LPWSTR),
        ("dwX", wt.DWORD),
        ("dwY", wt.DWORD),
        ("dwXSize", wt.DWORD),
        ("dwYSize", wt.DWORD),
        ("dwXCountChars", wt.DWORD),
        ("dwYCountChars", wt.DWORD),
        ("dwFillAttribute", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("wShowWindow", wt.WORD),
        ("cbReserved2", wt.WORD),
        ("lpReserved2", ctypes.c_void_p),
        ("hStdInput", wt.HANDLE),
        ("hStdOutput", wt.HANDLE),
        ("hStdError", wt.HANDLE),
    )


class STARTUPINFOEXW(ctypes.Structure):
    _fields_ = (("StartupInfo", STARTUPINFOW), ("lpAttributeList", ctypes.c_void_p))


class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = (("hProcess", wt.HANDLE), ("hThread", wt.HANDLE), ("dwProcessId", wt.DWORD), ("dwThreadId", wt.DWORD))


class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = (
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", wt.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wt.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wt.DWORD),
        ("SchedulingClass", wt.DWORD),
    )


class IO_COUNTERS(ctypes.Structure):
    _fields_ = tuple(
        (name, ctypes.c_uint64)
        for name in (
            "ReadOperationCount",
            "WriteOperationCount",
            "OtherOperationCount",
            "ReadTransferCount",
            "WriteTransferCount",
            "OtherTransferCount",
        )
    )


class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = (
        ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    )


def _declare() -> None:
    """The Win32 calls this file makes, with their types: without them ctypes cuts a handle to 32 bits."""
    handle, dword, pointer = wt.HANDLE, wt.DWORD, ctypes.c_void_p
    calls: dict[str, tuple[object, tuple[object, ...]]] = {
        "CreatePipe": (wt.BOOL, (ctypes.POINTER(handle), ctypes.POINTER(handle), pointer, dword)),
        "CreatePseudoConsole": (ctypes.c_long, (COORD, handle, handle, dword, ctypes.POINTER(handle))),
        "ClosePseudoConsole": (None, (handle,)),
        "InitializeProcThreadAttributeList": (wt.BOOL, (pointer, dword, dword, ctypes.POINTER(ctypes.c_size_t))),
        "UpdateProcThreadAttribute": (
            wt.BOOL,
            (pointer, dword, ctypes.c_size_t, pointer, ctypes.c_size_t, pointer, pointer),
        ),
        "DeleteProcThreadAttributeList": (None, (pointer,)),
        "CreateProcessW": (
            wt.BOOL,
            (
                wt.LPCWSTR,
                wt.LPWSTR,
                pointer,
                pointer,
                wt.BOOL,
                dword,
                pointer,
                wt.LPCWSTR,
                pointer,
                ctypes.POINTER(PROCESS_INFORMATION),
            ),
        ),
        "ResumeThread": (dword, (handle,)),
        "ReadFile": (wt.BOOL, (handle, pointer, dword, ctypes.POINTER(dword), pointer)),
        "WriteFile": (wt.BOOL, (handle, pointer, dword, ctypes.POINTER(dword), pointer)),
        "CloseHandle": (wt.BOOL, (handle,)),
        "WaitForSingleObject": (dword, (handle, dword)),
        "GetExitCodeProcess": (wt.BOOL, (handle, ctypes.POINTER(dword))),
        "TerminateProcess": (wt.BOOL, (handle, wt.UINT)),
        "CreateJobObjectW": (handle, (pointer, wt.LPCWSTR)),
        "SetInformationJobObject": (wt.BOOL, (handle, ctypes.c_int, pointer, dword)),
        "AssignProcessToJobObject": (wt.BOOL, (handle, handle)),
        "TerminateJobObject": (wt.BOOL, (handle, wt.UINT)),
        "AttachConsole": (wt.BOOL, (dword,)),
        "FreeConsole": (wt.BOOL, ()),
        "SetConsoleCtrlHandler": (wt.BOOL, (pointer, wt.BOOL)),
        "CreateFileW": (handle, (wt.LPCWSTR, dword, dword, pointer, dword, dword, handle)),
        "GetConsoleScreenBufferInfo": (wt.BOOL, (handle, ctypes.POINTER(CONSOLE_SCREEN_BUFFER_INFO))),
        "ReadConsoleOutputCharacterW": (wt.BOOL, (handle, wt.LPWSTR, dword, COORD, ctypes.POINTER(dword))),
    }
    for name, (result, arguments) in calls.items():
        call = getattr(k32, name)
        call.restype = result
        call.argtypes = arguments


def _check(done: object, what: str) -> None:
    if not done:
        raise OSError(f"{what} failed: {ctypes.WinError(ctypes.get_last_error()).strerror}")


def _environment(over: dict[str, str]) -> ctypes.Array[ctypes.c_wchar]:
    """This process's variables with `over` laid on them, as CreateProcess takes them: sorted, each ended by a NUL."""
    variables = {name.upper(): (name, value) for name, value in os.environ.items()}
    variables.update({name.upper(): (name, value) for name, value in over.items()})
    block = "".join(f"{name}={value}\0" for _, (name, value) in sorted(variables.items()))
    return ctypes.create_unicode_buffer(block + "\0")


class Session:
    """A program in a pseudoconsole of its own, in a job that ends with this host."""

    def __init__(self, *, argv: list[str], cwd: str, env: dict[str, str], columns: int, rows: int) -> None:
        self.brackets = False
        self._reading = threading.Lock()
        self._writing = threading.Lock()
        self._shown = ""
        in_read, in_write, out_read, out_write = wt.HANDLE(), wt.HANDLE(), wt.HANDLE(), wt.HANDLE()
        _check(k32.CreatePipe(ctypes.byref(in_read), ctypes.byref(in_write), None, 0), "CreatePipe")
        _check(k32.CreatePipe(ctypes.byref(out_read), ctypes.byref(out_write), None, 0), "CreatePipe")
        self._console = wt.HANDLE()
        result = k32.CreatePseudoConsole(COORD(columns, rows), in_read, out_write, 0, ctypes.byref(self._console))
        if result != 0:
            raise OSError(f"CreatePseudoConsole failed: {result & 0xFFFFFFFF:#010x}")
        # The pseudoconsole holds its own copies of these two ends.
        k32.CloseHandle(in_read)
        k32.CloseHandle(out_write)
        self._input, self._output = in_write, out_read

        size = ctypes.c_size_t()
        k32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        attributes = ctypes.create_string_buffer(size.value)
        _check(k32.InitializeProcThreadAttributeList(attributes, 1, 0, ctypes.byref(size)), "InitializeProcThreadAttributeList")
        _check(
            k32.UpdateProcThreadAttribute(attributes, 0, PSEUDOCONSOLE, self._console, ctypes.sizeof(wt.HANDLE), None, None),
            "UpdateProcThreadAttribute",
        )
        startup = STARTUPINFOEXW()
        startup.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW)
        # With no handles named, the program takes the pseudoconsole's. Left out, a program whose host has its own
        # output redirected (this host: the hub gives it none) writes there, and its screen stays empty.
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES
        startup.lpAttributeList = ctypes.cast(attributes, ctypes.c_void_p)
        started = PROCESS_INFORMATION()
        # The hub starts this host in a process group of its own, which Windows makes deaf to Ctrl+C, and a program
        # inherits that: hear it again before the program starts, so that Ctrl+C in its console is the program's.
        k32.SetConsoleCtrlHandler(None, False)
        command = ctypes.create_unicode_buffer(subprocess.list2cmdline(argv))
        flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED
        try:
            _check(
                k32.CreateProcessW(None, command, None, None, False, flags, _environment(env), cwd, ctypes.byref(startup), ctypes.byref(started)),
                f"starting {argv[0]} in {cwd}",
            )
        finally:
            k32.DeleteProcThreadAttributeList(attributes)
            # This host is in the program's console only to read its screen: its Ctrl+C is never this host's.
            k32.SetConsoleCtrlHandler(None, True)
        self.pid = int(started.dwProcessId)
        self._process = started.hProcess
        self._job = self._job_of(started.hProcess)
        k32.ResumeThread(started.hThread)
        k32.CloseHandle(started.hThread)
        threading.Thread(target=self._drain, daemon=True).start()

    @staticmethod
    def _job_of(process: wt.HANDLE) -> wt.HANDLE | None:
        """A job that holds the program and all it starts, ended when this host is: nothing is left running.

        Only a program that asks to leave it (CREATE_BREAKAWAY_FROM_JOB) outlives the session: the hub, when a chat
        restarts it with ops\\hub.ps1. Node and Python never ask by themselves.
        """
        job = k32.CreateJobObjectW(None, None)
        if not job:
            return None
        limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        limits.BasicLimitInformation.LimitFlags = KILL_ON_JOB_CLOSE | BREAKAWAY_OK
        held = k32.SetInformationJobObject(job, EXTENDED_LIMITS, ctypes.byref(limits), ctypes.sizeof(limits))
        if held and k32.AssignProcessToJobObject(job, process):
            return wt.HANDLE(job)
        k32.CloseHandle(job)
        return None

    def _drain(self) -> None:
        """Reads what the pseudoconsole draws, which nothing here shows, and notes whether pastes go in brackets."""
        buffer = ctypes.create_string_buffer(65536)
        read = wt.DWORD()
        tail = b""
        while k32.ReadFile(self._output, buffer, len(buffer), ctypes.byref(read), None) and read.value:
            data = tail + buffer.raw[: read.value]
            on, off = data.rfind(BRACKETS_ON), data.rfind(BRACKETS_OFF)
            if on != off:
                self.brackets = on > off
            tail = data[-(len(BRACKETS_ON) - 1) :]

    def write(self, text: str, *, paste: bool) -> None:
        """Types `text`. A paste's lines end with a carriage return, as tmux pastes them, in brackets where asked."""
        if paste:
            text = text.replace("\r\n", "\r").replace("\n", "\r")
            if self.brackets:
                text = f"\x1b[200~{text}\x1b[201~"
        data = text.encode()
        with self._writing:
            written = wt.DWORD()
            sent = 0
            while sent < len(data):
                part = data[sent : sent + 4096]
                _check(k32.WriteFile(self._input, part, len(part), ctypes.byref(written), None), "writing to the terminal")
                sent += written.value

    def screen(self) -> str:
        """What the screen shows: its rows, each without the spaces at its end."""
        with self._reading:
            # In the program's console only while reading it: a console's close reaches every program in it.
            if not k32.AttachConsole(self.pid):
                return self._shown
            try:
                self._shown = self._read_screen()
            finally:
                k32.FreeConsole()
            return self._shown

    def _read_screen(self) -> str:
        screen = k32.CreateFileW("CONOUT$", GENERIC_READ_WRITE, SHARE_READ_WRITE, None, OPEN_EXISTING, 0, None)
        if screen == INVALID_HANDLE:
            return self._shown
        try:
            info = CONSOLE_SCREEN_BUFFER_INFO()
            if not k32.GetConsoleScreenBufferInfo(screen, ctypes.byref(info)):
                return self._shown
            width = info.dwSize.X
            line = ctypes.create_unicode_buffer(width + 1)
            read = wt.DWORD()
            rows = []
            for row in range(info.srWindow.Top, info.srWindow.Bottom + 1):
                if not k32.ReadConsoleOutputCharacterW(screen, line, width, COORD(0, row), ctypes.byref(read)):
                    return self._shown
                rows.append(line[: read.value].rstrip())
            return "\n".join(rows) + "\n"
        finally:
            k32.CloseHandle(screen)

    def ended(self, wait_ms: int) -> bool:
        return bool(k32.WaitForSingleObject(self._process, wait_ms) == WAIT_OBJECT_0)

    def close(self) -> None:
        """Closes the console, which tells the programs in it to end, then ends what is left of them."""
        with self._reading:
            closing = threading.Thread(target=k32.ClosePseudoConsole, args=(self._console,), daemon=True)
            closing.start()
            self.ended(3000)
            if self._job is not None:
                k32.TerminateJobObject(self._job, 1)
            else:
                k32.TerminateProcess(self._process, 1)
            closing.join(2)


class Control(BaseHTTPRequestHandler):
    """The hub's requests. Each carries the token: another program on this machine can reach the port, not use it."""

    server: "ControlServer"

    def _allowed(self) -> bool:
        given = self.headers.get("x-token") or ""
        local = self.headers.get("host") == f"127.0.0.1:{self.server.server_port}"
        if local and secrets.compare_digest(given.encode(), self.server.token.encode()):
            return True
        self._send(HTTPStatus.FORBIDDEN, {"error": "not the hub"})
        return False

    def do_GET(self) -> None:
        if not self._allowed():
            return
        if self.path == "/ping":
            self._send(HTTPStatus.OK, {"running": True})
        elif self.path == "/screen":
            self._send(HTTPStatus.OK, {"screen": self.server.session.screen()})
        else:
            self._send(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def do_POST(self) -> None:
        if not self._allowed():
            return
        length = int(self.headers.get("content-length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            self._send(HTTPStatus.BAD_REQUEST, {"error": "not JSON"})
            return
        if self.path == "/write" and isinstance(body, dict) and isinstance(body.get("text"), str):
            try:
                self.server.session.write(body["text"], paste=body.get("paste") is True)
            except OSError as error:
                self._send(HTTPStatus.GONE, {"error": str(error)})
            else:
                self._send(HTTPStatus.OK, {})
        elif self.path == "/kill":
            self._send(HTTPStatus.OK, {})
            self.server.killed.set()
        else:
            self._send(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def log_message(self, format: str, *args: object) -> None:
        return

    def _send(self, status: HTTPStatus, body: dict[str, object]) -> None:
        sent = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(sent)))
        self.end_headers()
        self.wfile.write(sent)


class ControlServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, session: Session) -> None:
        super().__init__(("127.0.0.1", 0), Control)
        self.session = session
        self.token = secrets.token_urlsafe(24)
        self.killed = threading.Event()


def _forget(state: Path, token: str) -> None:
    """Removes the state file if it is still this host's: a session started again under the name has its own."""
    try:
        if json.loads(state.read_text(encoding="utf-8")).get("token") == token:
            state.unlink()
    except (OSError, ValueError):  # fmt: skip - also read by a Python older than the engine's
        return


def host(state: Path) -> int:
    """Runs the launch on the standard input in a pseudoconsole until it ends or the hub ends it."""
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGBREAK, signal.SIG_IGN)
    # A host that has a console of its own (it was not started detached) cannot enter its session's to read it.
    k32.FreeConsole()
    launch = json.loads(sys.stdin.buffer.read().decode())
    # The interpreter itself, not an environment's starter of it: that would be one more process in each session.
    python = getattr(sys, "_base_executable", None) or sys.executable
    runner = [python, "-I", str(Path(__file__).resolve()), "--run", *launch["argv"]]
    session = Session(
        argv=runner,
        cwd=launch["cwd"],
        env=launch.get("env", {}),
        columns=int(launch.get("columns", 120)),
        rows=int(launch.get("rows", 45)),
    )
    server = ControlServer(session)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    written = state.with_name(state.name + ".new")
    written.write_text(json.dumps({"pid": os.getpid(), "port": server.server_port, "token": server.token}), encoding="utf-8")
    written.replace(state)
    try:
        while not session.ended(250) and not server.killed.is_set():
            pass
    finally:
        _forget(state, server.token)
        session.close()
        server.shutdown()
    return 0


def run(argv: list[str]) -> int:
    """Runs the program in this console and, when it ended with an error, tells so and holds the screen a while."""
    # Ctrl+C in this console is the program's to take.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGBREAK, signal.SIG_IGN)
    try:
        code = subprocess.call(argv)
    except OSError as error:
        sys.stdout.write(f"\n{argv[0]} did not start: {error}\n")
        code = 127
    if code != 0:
        sys.stdout.write(f"\nclaude exited with code {code}\n")
        sys.stdout.flush()
        time.sleep(SHOWN_AFTER_AN_ERROR_SECONDS)
    return code


def main() -> int:
    if len(sys.argv) >= 3 and sys.argv[1] == "--run":
        return run(sys.argv[2:])
    if len(sys.argv) != 2:
        sys.stderr.write("usage: conpty_host.py <state file>, with the launch as JSON on the standard input\n")
        return 2
    _declare()
    state = Path(sys.argv[1])
    try:
        return host(state)
    except Exception as error:  # noqa: BLE001 - whatever stopped the start, the hub reads it here
        state.with_name(state.name + ".error").write_text(f"{type(error).__name__}: {error}", encoding="utf-8")
        return 1


if __name__ == "__main__":
    sys.exit(main())
