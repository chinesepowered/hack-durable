"""The durable worker process: the one the demo kills with SIGKILL.

It holds no state of its own. On start it reopens the relate store (replaying its WAL) and
connects to the Diagrid workflow engine, which hands it any in-flight workflow to resume.
"""

from __future__ import annotations

import logging
import os
import signal
import time

import dapr.ext.workflow as wf

from . import events, workflow
from .config import GRAPH_DIR, diagrid_mode
from .graph import GraphStore


def main() -> None:
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(name)s %(message)s")
    t0 = time.time()
    workflow.STORE = GraphStore(GRAPH_DIR)  # reopening replays relate's WAL after a crash
    rt = wf.WorkflowRuntime()
    workflow.register(rt)
    rt.start()
    try:
        rt.wait_for_worker_ready(timeout=30)
    except Exception:
        pass
    events.emit("durable", "info", f"worker pid {os.getpid()} connected to Diagrid ({diagrid_mode()}) "
                f"in {time.time() - t0:.1f}s", pid=os.getpid())
    signal.signal(signal.SIGTERM, lambda *_: (rt.shutdown(), os._exit(0)))
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    main()
