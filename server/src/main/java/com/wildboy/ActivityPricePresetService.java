package com.wildboy;

import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ActivityPricePresetService {
  public record Preset(String id, String name, int priceCents, long version) {}

  public record Input(
      @NotBlank @Size(max = 40) String name,
      @JsonDeserialize(using = StrictIntegerDeserializer.class) @NotNull @Min(0) @Max(100000000)
      Integer priceCents,
      @Min(0) Long version) {}

  private final JdbcTemplate db;
  private final ActivityService activities;

  public ActivityPricePresetService(JdbcTemplate db, ActivityService activities) {
    this.db = db;
    this.activities = activities;
  }

  static String nameKey(String name) {
    return name.strip().toLowerCase(Locale.ROOT);
  }

  public Models.Page<Preset> list(String query, int page, int size) {
    ActivityService.pageCheck(page, size);
    String term = nameKey(query == null ? "" : query);
    if (term.length() > 120) throw new ApiException(400, "INVALID_PRICE_PRESET_QUERY", "搜索内容过长");
    String from = " FROM activity_price_preset WHERE (? = '' OR strpos(name_key, ?) > 0)";
    long total = db.queryForObject("SELECT COUNT(*)" + from, Long.class, term, term);
    var items = db.query("SELECT id, name, price_cents, version" + from
        + " ORDER BY last_used_at DESC, id LIMIT ? OFFSET ?", (row, i) ->
        new Preset(row.getString("id"), row.getString("name"), row.getInt("price_cents"), row.getLong("version")),
        term, term, size, page * size);
    return new Models.Page<>(items, total, page, size, (long) (page + 1) * size < total);
  }

  @Transactional
  public Preset create(Input input, String actor) {
    String id = UUID.randomUUID().toString();
    String name = input.name().strip();
    try {
      db.update("INSERT INTO activity_price_preset(id,name,name_key,price_cents) VALUES (?,?,?,?)",
          id, name, nameKey(name), input.priceCents());
    } catch (DuplicateKeyException e) {
      throw ApiException.conflict("DUPLICATE_PRICE_PRESET", "历史价格中已有同名同价的档位");
    }
    activities.audit(actor, id, "ACTIVITY_PRICE_PRESET_CREATE");
    return new Preset(id, name, input.priceCents(), 0);
  }

  @Transactional
  public Preset update(String id, Input input, String actor) {
    if (input.version() == null) throw new ApiException(400, "INVALID_VERSION", "请提供记录版本");
    String name = input.name().strip();
    try {
      requireChanged(db.update("""
          UPDATE activity_price_preset SET name=?, name_key=?, price_cents=?,
              version=version+1 WHERE id=? AND version=?
          """, name, nameKey(name), input.priceCents(), id, input.version()));
    } catch (DuplicateKeyException e) {
      throw ApiException.conflict("DUPLICATE_PRICE_PRESET", "历史价格中已有同名同价的档位");
    }
    activities.audit(actor, id, "ACTIVITY_PRICE_PRESET_UPDATE");
    return new Preset(id, name, input.priceCents(), input.version() + 1);
  }

  @Transactional
  public void delete(String id, long version, String actor) {
    requireChanged(db.update("DELETE FROM activity_price_preset WHERE id=? AND version=?", id, version));
    activities.audit(actor, id, "ACTIVITY_PRICE_PRESET_DELETE");
  }

  private void requireChanged(int changed) {
    if (changed == 0) throw ApiException.conflict("STALE_VERSION", "历史价格已变化，请重新加载后操作");
  }

  // Called in the same transaction as the activity's price update. Sort writes by
  // unique key so two activities can remember overlapping presets safely.
  void remember(List<Models.ActivityPriceOption> previous, List<Models.ActivityPriceOption> next) {
    var changed = next.stream().filter(option -> !previous.contains(option))
        .sorted(Comparator.comparing(option -> nameKey(option.name()))).toList();
    for (var option : changed) {
      db.update("""
          INSERT INTO activity_price_preset(id,name,name_key,price_cents) VALUES (?,?,?,?)
          ON CONFLICT (name_key,price_cents) DO UPDATE SET last_used_at=CURRENT_TIMESTAMP
          """, UUID.randomUUID().toString(), option.name(), nameKey(option.name()), option.priceCents());
    }
  }
}
