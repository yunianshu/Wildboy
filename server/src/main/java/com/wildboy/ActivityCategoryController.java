package com.wildboy;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ActivityCategoryController {
  public record Item(String id, String name, int sortOrder, long version) {}
  public record Input(@NotBlank @Size(max = 40) String name,
      @NotNull @Min(0) @Max(9999) Integer sortOrder, @Min(0) Long version) {}
  private final JdbcTemplate db;
  private final ActivityService activities;

  public ActivityCategoryController(JdbcTemplate db, ActivityService activities) {
    this.db = db;
    this.activities = activities;
  }

  @GetMapping({"/activity-categories", "/admin/activity-categories"})
  public List<Item> list() {
    return db.query("SELECT id,name,sort_order,version FROM activity_category ORDER BY sort_order,id",
        (r,n) -> new Item(r.getString("id"), r.getString("name"), r.getInt("sort_order"), r.getLong("version")));
  }

  @PostMapping("/admin/activity-categories")
  @ResponseStatus(HttpStatus.CREATED)
  @Transactional
  public Item create(@Valid @RequestBody Input input, @AuthenticationPrincipal Models.User user) {
    String id = UUID.randomUUID().toString();
    String name = input.name().strip();
    if (db.update("INSERT INTO activity_category(id,name,sort_order) VALUES (?,?,?) ON CONFLICT DO NOTHING",
        id, name, input.sortOrder()) == 0) throw duplicate();
    activities.audit(user.id(), id, "ACTIVITY_CATEGORY_CREATE");
    return new Item(id, name, input.sortOrder(), 0);
  }

  @PutMapping("/admin/activity-categories/{id}")
  @Transactional
  public Item update(@PathVariable String id, @Valid @RequestBody Input input,
      @AuthenticationPrincipal Models.User user) {
    if (input.version() == null) throw new ApiException(400, "VERSION_REQUIRED", "请刷新分类后再编辑");
    String name = input.name().strip();
    int changed;
    try {
      changed = db.update("UPDATE activity_category SET name=?,sort_order=?,version=version+1 WHERE id=? AND version=?",
          name, input.sortOrder(), id, input.version());
    } catch (org.springframework.dao.DuplicateKeyException e) {
      throw duplicate();
    }
    if (changed == 0) {
      if (!Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS (SELECT 1 FROM activity_category WHERE id=?)", Boolean.class, id)))
        throw ApiException.notFound();
      throw ApiException.conflict("VERSION_CONFLICT", "分类已被修改，请刷新后再试");
    }
    activities.audit(user.id(), id, "ACTIVITY_CATEGORY_UPDATE");
    return new Item(id, name, input.sortOrder(), input.version()+1);
  }

  private ApiException duplicate() {
    return ApiException.conflict("DUPLICATE_ACTIVITY_CATEGORY", "活动分类名称已存在");
  }
}
