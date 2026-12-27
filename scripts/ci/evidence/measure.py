from evidence import LANE, finish

if LANE.startswith("pair-"):
    from pairs import run
    run()
elif LANE == "clippy":
    import excerpts
elif LANE == "rust":
    from rust import run
    run()
elif LANE == "release":
    import releases
else:
    raise ValueError(LANE)

finish()
