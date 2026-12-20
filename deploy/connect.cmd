@echo off
setlocal
echo Open http://localhost:8091 while this secure tunnel is running.
ssh -o ExitOnForwardFailure=yes -L 127.0.0.1:8091:127.0.0.1:8091 -t wlanpi@192.168.200.10 "if test -f /var/lib/wifi-survey/setup-code 2>/dev/null || sudo test -f /var/lib/wifi-survey/setup-code; then echo First-run setup code:; sudo cat /var/lib/wifi-survey/setup-code; fi; echo Tunnel ready. Press Ctrl+C to exit.; exec sleep infinity"
