import logging
import os
import sys
import threading

from flask import Flask, jsonify, request

from engine import BandwidthEngine

LOG_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "engine.log")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    handlers=[logging.FileHandler(LOG_FILE, mode="a"), logging.StreamHandler(sys.stdout)],
)
log = logging.getLogger("bandwidth-manager")

app = Flask(__name__)
engine = BandwidthEngine()
start_lock = threading.Lock()


def ensure_started():
    with start_lock:
        if not engine.running:
            engine.start()


@app.route("/api/status")
def status():
    return jsonify({
        "running": engine.running,
        "error": engine.error,
    })


@app.route("/api/start", methods=["POST"])
def start():
    try:
        ensure_started()
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@app.route("/api/processes")
def processes():
    if not engine.running:
        try:
            ensure_started()
        except Exception as e:
            return jsonify({"running": False, "error": str(e), "processes": []})
    return jsonify(engine.snapshot())


@app.route("/api/prioritize", methods=["POST"])
def prioritize():
    data = request.get_json(force=True, silent=True) or {}
    pid = data.get("pid")
    engine.set_priority(int(pid) if pid else None)
    return jsonify({"ok": True, "priority_pid": engine.priority_pid})


@app.route("/api/throttle", methods=["POST"])
def throttle():
    data = request.get_json(force=True, silent=True) or {}
    kbps = data.get("kbps")
    try:
        engine.set_throttle_kbps(float(kbps))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "error": "invalid kbps"}), 400
    return jsonify({"ok": True, "throttle_kbps": int(engine.throttle_bytes_per_sec * 8 / 1024)})


@app.route("/api/shutdown", methods=["POST"])
def shutdown():
    engine.stop()
    threading.Timer(0.3, lambda: os._exit(0)).start()
    return jsonify({"ok": True})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5741
    try:
        ensure_started()
    except Exception as e:
        log.error("failed to start capture engine: %s", e)
        log.error("this usually means the app is not running as Administrator")
    log.info("backend listening on http://127.0.0.1:%s", port)
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
