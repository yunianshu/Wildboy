package com.wildboy;

import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationState;
import org.flywaydb.core.api.MigrationVersion;
import org.springframework.boot.autoconfigure.flyway.FlywayMigrationStrategy;
import org.springframework.stereotype.Component;

/** The early-bird release shipped V44 before the three V43.x migrations from the other branch. */
@Component
class BranchMigrationStrategy implements FlywayMigrationStrategy {
  private static final String EARLY_BIRD = "44";
  private static final Set<String> MERGED_VERSIONS = Set.of("43.1", "43.2", "43.3");

  @Override
  public void migrate(Flyway flyway) {
    var config = flyway.getConfiguration();
    if (!config.isOutOfOrder() && config.getTarget().compareTo(MigrationVersion.fromVersion(EARLY_BIRD)) >= 0) {
      var history = Arrays.asList(flyway.info().all());
      boolean released = history.stream().anyMatch(m -> m.getVersion() != null
          && EARLY_BIRD.equals(m.getVersion().toString()) && m.getState() == MigrationState.SUCCESS);
      var missing = history.stream().filter(m -> m.getState() == MigrationState.IGNORED)
          .map(m -> m.getVersion().toString()).collect(Collectors.toSet());
      if (released && !missing.isEmpty() && MERGED_VERSIONS.containsAll(missing)) {
        Flyway.configure().configuration(config).outOfOrder(true).group(true).target(EARLY_BIRD).load().migrate();
      }
    }
    flyway.migrate();
  }
}
