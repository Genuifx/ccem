from evidence import LANE, finish

if LANE.startswith("pair-"):
    from pairs import run
    run()
elif LANE == "clippy":
    import excerpts
elif LANE == "windows":
    import windows
elif LANE == "rust":
    from rust import run
    run()
elif LANE in ("release", "mac-release"):
    import releases
elif LANE == "audit":
    from advisories import run
    run()
elif LANE == "tooling":
    import tooling
elif LANE.startswith(("node-", "browser-")):
    from variants import run
    run()
else:
    raise ValueError(LANE)

finish()
