# Banked show segments

`SEGMENT_BANK=on` starts an independent writer beside the show runner. The writer reads the alert recap, radar status, and camera queue from the hub, asks the configured NVIDIA model for one grounded 20–60 second segment, validates each sentence through the bank validator and hub speak guard, then synthesizes it with the configured voice engine. The runner stores ready audio in `.segment-bank.json` and queues it through the ordinary voice service, preserving its final guard and urgent warning pre-emption.

The target is 480 seconds and the under-minimum warning threshold is 120 seconds. `BANK_TARGET_SECONDS` and `BANK_MIN_SECONDS` can override those values. `SEGMENT_BANK_FILE` changes the gitignored state path. `WRITER_MODEL` defaults to the model configured for Derecho's NVIDIA agents. `BANK_WRITER_INTERVAL_MS` controls the writer's poll interval. `SEGMENT_BANK=off` disables the bank and keeps the existing runner behavior.

The bank holds one mode at a time. An alert change drops segments for that mode, expiry is 10 minutes, and a mode change clears the other mode. Ready speech updates `/status` and the Voice panel in `/controls`. The existing bridge pool and look-ahead remain available when the bank is empty.

Start the writer by itself with `npm run segment-writer`; `start:all` and `start-agents.ps1` also start it. `stop-all.ps1` stops it with the other Node processes.
