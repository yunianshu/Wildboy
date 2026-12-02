package com.wildboy;

import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.Location;
import org.flywaydb.core.api.MigrationState;
import org.flywaydb.core.api.MigrationVersion;
import org.flywaydb.core.api.configuration.FluentConfiguration;
import org.springframework.boot.autoconfigure.flyway.FlywayConfigurationCustomizer;
import org.springframework.boot.autoconfigure.flyway.FlywayMigrationStrategy;
import org.springframework.stereotype.Component;

/** Resolves branch migrations while retaining validation of the applied scripts. */
@Component
class BranchMigrationStrategy implements FlywayConfigurationCustomizer, FlywayMigrationStrategy {
  private static final String EARLY_BIRD = "44";
  private static final Set<String> MERGED_VERSIONS = Set.of("43.1", "43.2", "43.3");
  private static final String GEAR_LOCATION = "classpath:db/migration-recommended-gear";
  private static final String DELIVERY_LOCATION = "classpath:db/migration-shop-delivery";

  @Override
  public void customize(FluentConfiguration config) {
    var locations = Arrays.stream(config.getLocations()).map(Location::getDescriptor).toList();
    if (!locations.contains(GEAR_LOCATION)) return;

    // Each branch shipped a different V47 script. Use the one already recorded in this database.
    boolean deliveryFirst = Arrays.stream(config.load().info().applied())
        .anyMatch(migration -> "V47__shop_delivery_signature.sql".equals(migration.getScript()));
    if (deliveryFirst) {
      config.locations(locations.stream()
          .map(location -> GEAR_LOCATION.equals(location) ? DELIVERY_LOCATION : location)
          .toArray(String[]::new));
    }
  }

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
