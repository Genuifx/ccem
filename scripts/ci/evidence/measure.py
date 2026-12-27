from evidence import LANE, finish

if LANE.startswith("pair-"):
    from pairs import run
    run()
elif LANE == "clippy":
    import excerpts
else:
    raise ValueError(LANE)

finish()
