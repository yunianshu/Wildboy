import shutil
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


MIGRATIONS = "BOOT-INF/classes/db/migration/"
EARLY_BIRD = MIGRATIONS + "V44__activity_early_bird.sql"
BACKFILL = (
    MIGRATIONS + "V43_1__activity_precautions.sql",
    MIGRATIONS + "V43_2__activity_draft_schedule.sql",
    MIGRATIONS + "V43_3__activity_categories.sql",
)
STRATEGY = "BOOT-INF/classes/com/wildboy/BranchMigrationStrategy.class"


def prepare(previous, candidate, rollback):
    with ZipFile(previous) as old, ZipFile(candidate) as new:
        old_names = set(old.namelist())
        missing = [entry for entry in BACKFILL if entry not in old_names]
        if EARLY_BIRD not in old_names or not missing:
            return False
        for entry in BACKFILL:
            if entry in old_names and old.read(entry) != new.read(entry):
                raise ValueError(f"Rollback migration differs from deployed migration: {entry}")
        additions = {entry: new.read(entry) for entry in missing}
        if STRATEGY not in old_names:
            additions[STRATEGY] = new.read(STRATEGY)

    # Append entries without recompressing Spring Boot's stored nested libraries.
    shutil.copyfile(previous, rollback)
    try:
        with ZipFile(rollback, "a", ZIP_DEFLATED) as jar:
            for name, contents in additions.items():
                jar.writestr(name, contents)
    except Exception:
        rollback.unlink(missing_ok=True)
        raise
    return True


if __name__ == "__main__":
    if prepare(*(Path(argument) for argument in sys.argv[1:])):
        print("Prepared V44 rollback package with the original V43.x migrations.")
