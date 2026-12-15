package com.wildboy;

import com.wildboy.MembershipModels.PricingMode;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.io.IOException;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class ActivityMemberPricingService {
  record Rule(@NotBlank @Size(max=36) String tierId, @NotNull PricingMode pricingMode,
      @JsonDeserialize(using=StrictIntegerDeserializer.class) @NotNull @Min(0) @Max(100000000) Integer pricingValue,
      @NotNull @Pattern(regexp="ACCOUNT_ALL|ONE_BENEFIT") String participantPricing) {}
  record Settings(@NotNull @Min(0) Long version, @NotNull @Size(max=500) List<@NotNull @Valid Rule> rules) {}
  private final JdbcTemplate db;
  private final ObjectMapper json;
  private final ActivityService activities;

  ActivityMemberPricingService(JdbcTemplate db, ObjectMapper json, ActivityService activities) {
    this.db=db; this.json=json; this.activities=activities;
  }

  Settings get(String id) {
    activities.get(id,true);
    return read(id);
  }

  private Settings read(String id) {
    return db.query("SELECT version,rules_json FROM activity_member_pricing WHERE activity_id=?", (r,n)->{
      try {
        return new Settings(r.getLong(1),json.readValue(r.getString(2),new TypeReference<List<Rule>>() {}));
      } catch(IOException e) {
        throw new IllegalStateException("Invalid activity membership pricing",e);
      }
    },id).stream().findFirst().orElseGet(()->new Settings(0L,List.of()));
  }

  // Call while the booking transaction holds the activity lock.
  Rule forTier(String activityId,String tierId) {
    return read(activityId).rules().stream().filter(rule->rule.tierId().equals(tierId)).findFirst().orElse(null);
  }

  @Transactional
  Settings save(String id, Settings input, String actor) {
    var activity=activities.lock(id);
    var previous=read(id);
    if(!previous.version().equals(input.version())) throw ApiException.conflict("STALE_VERSION","会员优惠已被修改，请重新读取");
    if("CANCELLED".equals(activity.status()) || Boolean.TRUE.equals(db.queryForObject(
        "SELECT archived_at IS NOT NULL FROM activity WHERE id=?",Boolean.class,id)))
      throw ApiException.conflict("ACTIVITY_NOT_OPEN","已归档或取消的活动不能修改会员优惠");
    if(!input.rules().isEmpty() && activity.priceCents()<=0 && activity.priceOptions().stream().noneMatch(o->o.priceCents()>0))
      throw ApiException.conflict("ACTIVITY_MEMBER_PRICE_REQUIRES_PAID","请先保存活动报名原价或收费档位");
    var allowed=new HashSet<>(db.queryForList("SELECT id FROM membership_tier",String.class));
    var used=new HashSet<String>();
    for(var rule:input.rules()) {
      if(!allowed.contains(rule.tierId()) || !used.add(rule.tierId())
          || (rule.pricingMode()==PricingMode.DISCOUNT && (rule.pricingValue()<1 || rule.pricingValue()>10000))
          || (rule.pricingMode()==PricingMode.REDUCTION && rule.pricingValue()==0))
        throw new ApiException(400,"INVALID_ACTIVITY_MEMBER_PRICE","会员等级或优惠数值无效");
    }
    String encoded;
    try { encoded=json.writeValueAsString(input.rules()); }
    catch(IOException e) { throw new IllegalStateException("Cannot encode activity membership pricing",e); }
    var saved=new Settings(previous.version()+1,List.copyOf(input.rules()));
    db.update("""
        INSERT INTO activity_member_pricing(activity_id,rules_json,version) VALUES(?,?,?)
        ON CONFLICT(activity_id) DO UPDATE SET rules_json=EXCLUDED.rules_json,version=EXCLUDED.version
        """,id,encoded,saved.version());
    activities.audit(actor,id,"ACTIVITY_MEMBER_PRICING_EDIT");
    return saved;
  }
}
