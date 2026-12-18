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
PICKUP = MIGRATIONS + "V55__shop_pickup.sql"
COLOR_IMAGES = MIGRATIONS + "V56__product_color_images.sql"
ATTENDEE_LAYOUT = MIGRATIONS + "V58__attendee_preview_layout.sql"
NEW_ACTIVITY_NOTICE = MIGRATIONS + "V59__new_activity_notice.sql"
AVATAR_REMINDER = MIGRATIONS + "V60__legacy_avatar_reminder.sql"
SESSION_RENEWAL = MIGRATIONS + "V61__mini_program_session_renewal.sql"
ACTIVITY_APPEND = MIGRATIONS + "V62__activity_additional_bookings.sql"
LEADER_PRICING = MIGRATIONS + "V63__leader_activity_pricing.sql"
APPEND_FINGERPRINT = MIGRATIONS + "V64__registration_append_fingerprint.sql"
PRODUCT_VARIANTS = MIGRATIONS + "V65__product_priced_variants.sql"
PRODUCT_ARCHIVE = MIGRATIONS + "V66__product_listing_archive.sql"
PRODUCT_DEFAULT_VARIANT = MIGRATIONS + "V67__product_default_variant.sql"
PRODUCT_SALES_LOOKUP = MIGRATIONS + "V68__product_sales_lookup.sql"
PRODUCT_SIZES_AND_GALLERY = MIGRATIONS + "V69__expand_product_sizes_and_gallery.sql"
HOME_DISPLAY_COUNTS = MIGRATIONS + "V70__home_featured_display_counts.sql"
ACTIVITY_MEMBER_PRICE = MIGRATIONS + "V71__activity_member_pricing.sql"
WECHAT_IMPORT_AI_SETTINGS = MIGRATIONS + "V72__wechat_import_ai_settings.sql"
ACTIVITY_ROUTE_ARTICLE = MIGRATIONS + "V73__activity_route_article.sql"
ACTIVITY_ROUTE_ARTICLE_LABEL = MIGRATIONS + "V74__activity_route_article_label.sql"
STRATEGY = "BOOT-INF/classes/com/wildboy/BranchMigrationStrategy.class"


def same_migration(old, new, entry):
    # Git can check out identical SQL with CRLF on Windows and LF on Linux.
    # Flyway checksums these the same way. Preserve the installed bytes in
    # the rollback JAR and keep rejecting all actual SQL changes.
    return old.read(entry).replace(b"\r\n", b"\n") == new.read(entry).replace(b"\r\n", b"\n")


def prepare(previous, candidate, rollback):
    with ZipFile(previous) as old, ZipFile(candidate) as new:
        old_names = set(old.namelist())
        missing = [entry for entry in BACKFILL if entry not in old_names]
        additions = {}
        new_names = set(new.namelist())
        if EARLY_BIRD in old_names and missing:
            for entry in BACKFILL:
                if entry in old_names and not same_migration(old, new, entry):
                    raise ValueError(f"Rollback migration differs from deployed migration: {entry}")
            additions.update({entry: new.read(entry) for entry in missing})
            if STRATEGY not in old_names:
                additions[STRATEGY] = new.read(STRATEGY)
        # V56 only adds an optional column with a default. Older V55 code can read/write
        # its original fields, but strict Flyway still needs the exact applied script.
        if PICKUP in old_names and COLOR_IMAGES in new_names:
            if COLOR_IMAGES in old_names:
                if not same_migration(old, new, COLOR_IMAGES):
                    raise ValueError(f"Rollback migration differs from deployed migration: {COLOR_IMAGES}")
            else:
                additions[COLOR_IMAGES] = new.read(COLOR_IMAGES)
        # V59 only adds the optional new-activity subscription tables. A V58
        # rollback keeps existing orders working and pauses this new dispatcher.
        if ATTENDEE_LAYOUT in old_names and NEW_ACTIVITY_NOTICE in new_names:
            if NEW_ACTIVITY_NOTICE in old_names:
                if not same_migration(old, new, NEW_ACTIVITY_NOTICE):
                    raise ValueError(f"Rollback migration differs from deployed migration: {NEW_ACTIVITY_NOTICE}")
            else:
                additions[NEW_ACTIVITY_NOTICE] = new.read(NEW_ACTIVITY_NOTICE)
        # V61 is additive. This emergency package can start against the upgraded
        # schema; old code continues to honor existing valid access tokens.
        if AVATAR_REMINDER in old_names and SESSION_RENEWAL in new_names:
            if SESSION_RENEWAL in old_names:
                if not same_migration(old, new, SESSION_RENEWAL):
                    raise ValueError(f"Rollback migration differs from deployed migration: {SESSION_RENEWAL}")
            else:
                additions[SESSION_RENEWAL] = new.read(SESSION_RENEWAL)
        # Old booking code still serializes by account and rejects any existing active
        # order before create. Existing extra orders and receipt rows are retained.
        if SESSION_RENEWAL in old_names:
            for entry in (
                ACTIVITY_APPEND, LEADER_PRICING, APPEND_FINGERPRINT, PRODUCT_VARIANTS,
                PRODUCT_ARCHIVE, PRODUCT_DEFAULT_VARIANT, PRODUCT_SALES_LOOKUP,
            ):
                if entry not in new_names:
                    continue
                if entry in old_names and not same_migration(old, new, entry):
                    raise ValueError(f"Rollback migration differs from deployed migration: {entry}")
                if entry not in old_names:
                    additions[entry] = new.read(entry)
        # V69 widens existing checks and V70 updates compatible JSON. The previous
        # application can still read its fields, but Flyway needs both exact scripts.
        if PRODUCT_SALES_LOOKUP in old_names:
            for entry in (PRODUCT_SIZES_AND_GALLERY, HOME_DISPLAY_COUNTS):
                if entry in old_names:
                    if entry not in new_names or not same_migration(old, new, entry):
                        raise ValueError(f"Rollback migration missing or differs from deployed migration: {entry}")
                elif entry in new_names:
                    additions[entry] = new.read(entry)
        # V71 adds only per-activity settings. Older order snapshots remain readable,
        # but rollback must retain the exact migration to validate an upgraded database.
        if HOME_DISPLAY_COUNTS in old_names:
            if ACTIVITY_MEMBER_PRICE in old_names:
                if ACTIVITY_MEMBER_PRICE not in new_names or not same_migration(old, new, ACTIVITY_MEMBER_PRICE):
                    raise ValueError(f"Rollback migration missing or differs from deployed migration: {ACTIVITY_MEMBER_PRICE}")
            elif ACTIVITY_MEMBER_PRICE in new_names:
                additions[ACTIVITY_MEMBER_PRICE] = new.read(ACTIVITY_MEMBER_PRICE)
        # V72 creates an independent settings table. Previous application code
        # does not use it, but strict Flyway must see the exact migration.
        if ACTIVITY_MEMBER_PRICE in old_names:
            if WECHAT_IMPORT_AI_SETTINGS in old_names:
                if (WECHAT_IMPORT_AI_SETTINGS not in new_names
                        or not same_migration(old, new, WECHAT_IMPORT_AI_SETTINGS)):
                    raise ValueError(f"Rollback migration missing or differs from deployed migration: {WECHAT_IMPORT_AI_SETTINGS}")
            elif WECHAT_IMPORT_AI_SETTINGS in new_names:
                additions[WECHAT_IMPORT_AI_SETTINGS] = new.read(WECHAT_IMPORT_AI_SETTINGS)
        # The V73 column is optional and old code ignores it. Keep the exact
        # script in a V72 rollback to still validate an already upgraded DB.
        if WECHAT_IMPORT_AI_SETTINGS in old_names:
            if ACTIVITY_ROUTE_ARTICLE in old_names:
                if (ACTIVITY_ROUTE_ARTICLE not in new_names
                        or not same_migration(old, new, ACTIVITY_ROUTE_ARTICLE)):
                    raise ValueError(f"Rollback migration missing or differs from deployed migration: {ACTIVITY_ROUTE_ARTICLE}")
            elif ACTIVITY_ROUTE_ARTICLE in new_names:
                additions[ACTIVITY_ROUTE_ARTICLE] = new.read(ACTIVITY_ROUTE_ARTICLE)
        if ACTIVITY_ROUTE_ARTICLE in old_names or ACTIVITY_ROUTE_ARTICLE in additions:
            if ACTIVITY_ROUTE_ARTICLE_LABEL in old_names:
                if (ACTIVITY_ROUTE_ARTICLE_LABEL not in new_names
                        or not same_migration(old, new, ACTIVITY_ROUTE_ARTICLE_LABEL)):
                    raise ValueError(f"Rollback migration missing or differs from deployed migration: {ACTIVITY_ROUTE_ARTICLE_LABEL}")
            elif ACTIVITY_ROUTE_ARTICLE_LABEL in new_names:
                additions[ACTIVITY_ROUTE_ARTICLE_LABEL] = new.read(ACTIVITY_ROUTE_ARTICLE_LABEL)
        if not additions:
            return False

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
        print("Prepared rollback JAR with the required original migrations.")
