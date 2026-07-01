# Bandwidth Manager

See which apps on this PC are using the most network bandwidth right now, and
pick one to prioritize so it finishes faster.

## What this actually does (read this first)

**No app can increase the bandwidth your ISP or router gives you.** That's a
hardware/plan limit, not something software can change.

What this app *does* do: it watches all network traffic on your PC and, when
you prioritize an app, throttles every *other* app's traffic so your chosen
app gets a bigger share of the connection you already have. It's the same
technique used by tools like NetLimiter or cFosSpeed. Think "reallocating a
slice of the pie," not "baking a bigger pie."

## How it works

- **Monitoring**: the Python backend uses [WinDivert](https://reqrypt.org/windivert.html)
  (via `pydivert`) to see every IP packet and `psutil` to match each packet's
  port to the owning process, giving a live per-app bandwidth table.
- **Prioritizing**: when you select an app, all other processes' traffic is
  capped with a token-bucket rate limiter (packets over the cap are dropped,
  which makes TCP senders back off — a standard traffic-shaping technique).
  The prioritized app's traffic is left untouched.

## Requirements

- Windows 10/11 (WinDivert is Windows-only)
- Python 3.10+ (a virtualenv is already set up in `backend/venv`)
- Node.js + npm, for the Electron shell
- **Administrator rights**: WinDivert needs to install a small packet-filter
  driver, so the backend process is launched elevated. You'll get one UAC
  prompt when the app starts. The Electron window itself does *not* need to
  run elevated — only the background engine does.

## Setup

```
npm install
```

The Python backend already has its dependencies installed in
`backend/venv`. To reinstall from scratch:

```
cd backend
python -m venv venv
./venv/Scripts/pip install -r requirements.txt
```

## Run

```
npm start
```

On launch, Windows will show a UAC prompt to elevate the backend engine.
Accept it — this is what lets the app see and shape traffic for all
processes, not just itself. If you decline, the app will show an error
banner with a **Retry** button.

## Limitations

- Windows only.
- Throttling works by dropping packets for non-prioritized apps, which is
  effective but relies on TCP backing off — very aggressive UDP traffic
  (some games/streaming) may not slow down as cleanly as TCP downloads.
- All packets round-trip through user-mode WinDivert, so on very high-throughput
  links (100+ Mbps sustained) you may see some CPU overhead.
- This only affects contention *on this PC*. It has no effect on other
  devices on your WiFi network competing for the same router/ISP bandwidth.
