import socket
import threading
import time

import psutil
import pydivert

TCP = socket.IPPROTO_TCP
UDP = socket.IPPROTO_UDP


class BandwidthEngine:
    """Captures IP traffic with WinDivert, attributes it to owning processes via
    psutil's connection table, and throttles non-prioritized traffic with a
    token bucket so a chosen process gets a bigger share of the existing link.

    This reallocates bandwidth between processes on this PC. It cannot and does
    not increase the bandwidth provided by the ISP/router.
    """

    def __init__(self):
        self.lock = threading.Lock()
        self.running = False
        self.error = None

        self._stop_event = threading.Event()
        self._handle = None
        self._threads = []

        self.port_to_pid = {}   # (proto, local_port) -> pid
        self.pid_to_name = {}   # pid -> process name
        self.stats = {}         # pid -> counters (see _new_stat)

        self.priority_pid = None
        self.throttle_bytes_per_sec = 100 * 1024  # cap for all non-priority traffic combined

        self._tokens = 0.0
        self._last_refill = time.time()

    @staticmethod
    def _new_stat():
        return {
            "down_bytes": 0, "up_bytes": 0,
            "down_rate": 0, "up_rate": 0,
            "_last_down": 0, "_last_up": 0,
        }

    def start(self):
        with self.lock:
            if self.running:
                return
            try:
                handle = pydivert.WinDivert("ip and (tcp or udp) and !loopback")
                handle.open()
            except Exception as e:
                self.error = str(e)
                raise
            self._handle = handle
            self.running = True
            self.error = None
            self._stop_event.clear()

        self._threads = [
            threading.Thread(target=self._refresh_connections_loop, daemon=True),
            threading.Thread(target=self._capture_loop, daemon=True),
            threading.Thread(target=self._rate_loop, daemon=True),
        ]
        for t in self._threads:
            t.start()

    def stop(self):
        self._stop_event.set()
        with self.lock:
            self.running = False
            handle = self._handle
            self._handle = None
        if handle is not None:
            try:
                handle.close()
            except Exception:
                pass

    def set_priority(self, pid):
        with self.lock:
            self.priority_pid = pid

    def set_throttle_kbps(self, kbps):
        with self.lock:
            self.throttle_bytes_per_sec = max(1024, int(kbps * 1024 / 8))

    # -- connection -> pid mapping -------------------------------------------------

    def _refresh_connections_loop(self):
        while not self._stop_event.is_set():
            self._refresh_connections()
            self._stop_event.wait(1.0)

    def _refresh_connections(self):
        new_map = {}
        new_names = {}
        try:
            conns = psutil.net_connections(kind="inet")
        except Exception:
            return
        for c in conns:
            if c.pid is None or not c.laddr:
                continue
            proto = TCP if c.type == socket.SOCK_STREAM else UDP
            new_map[(proto, c.laddr.port)] = c.pid
            if c.pid not in new_names:
                try:
                    new_names[c.pid] = psutil.Process(c.pid).name()
                except Exception:
                    new_names[c.pid] = f"PID {c.pid}"
        with self.lock:
            self.port_to_pid = new_map
            self.pid_to_name.update(new_names)

    def _resolve_pid(self, packet):
        if packet.tcp is not None:
            proto = TCP
        elif packet.udp is not None:
            proto = UDP
        else:
            return 0
        local_port = packet.src_port if packet.is_outbound else packet.dst_port
        if local_port is None:
            return 0
        with self.lock:
            return self.port_to_pid.get((proto, local_port), 0)

    # -- capture / throttle loop ----------------------------------------------------

    def _capture_loop(self):
        while not self._stop_event.is_set():
            try:
                packet = self._handle.recv()
            except Exception:
                if self._stop_event.is_set():
                    break
                continue

            pid = self._resolve_pid(packet)
            size = len(packet.raw)

            with self.lock:
                st = self.stats.setdefault(pid, self._new_stat())
                if packet.is_inbound:
                    st["down_bytes"] += size
                else:
                    st["up_bytes"] += size

                allow = True
                if self.priority_pid is not None and pid != self.priority_pid:
                    allow = self._consume_token(size)

            if allow:
                try:
                    self._handle.send(packet)
                except Exception:
                    pass
            # else: dropped on purpose to throttle this process's traffic

    def _consume_token(self, size):
        now = time.time()
        elapsed = now - self._last_refill
        self._last_refill = now
        cap = self.throttle_bytes_per_sec
        self._tokens = min(cap, self._tokens + elapsed * cap)
        if self._tokens >= size:
            self._tokens -= size
            return True
        return False

    def _rate_loop(self):
        while not self._stop_event.is_set():
            self._stop_event.wait(1.0)
            with self.lock:
                for st in self.stats.values():
                    st["down_rate"] = st["down_bytes"] - st["_last_down"]
                    st["up_rate"] = st["up_bytes"] - st["_last_up"]
                    st["_last_down"] = st["down_bytes"]
                    st["_last_up"] = st["up_bytes"]

    # -- read-only snapshot for the API ----------------------------------------------

    def snapshot(self):
        with self.lock:
            rows = []
            for pid, st in self.stats.items():
                if pid == 0:
                    name = "Other / System"
                else:
                    name = self.pid_to_name.get(pid, f"PID {pid}")
                rows.append({
                    "pid": pid,
                    "name": name,
                    "down_rate": st["down_rate"],
                    "up_rate": st["up_rate"],
                    "down_total": st["down_bytes"],
                    "up_total": st["up_bytes"],
                    "prioritized": pid != 0 and pid == self.priority_pid,
                })
            rows.sort(key=lambda r: r["down_rate"] + r["up_rate"], reverse=True)
            return {
                "running": self.running,
                "error": self.error,
                "priority_pid": self.priority_pid,
                "throttle_kbps": int(self.throttle_bytes_per_sec * 8 / 1024),
                "processes": rows,
            }
