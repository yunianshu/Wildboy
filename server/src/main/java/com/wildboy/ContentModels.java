package com.wildboy;

import java.util.List;
import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.validation.constraints.*;
public final class ContentModels {
  public record Block(String type, String text, String url, String caption, List<List<String>> rows) {}
  public record Document(List<Block> blocks, long version) {}
  public record Input(@NotNull @Size(max=30) List<Block> blocks, @NotNull @Min(0) Long version) {}
  public record ProductDocument(List<Block> blocks, long version, List<Object> contentNodes) {}
  public record MarkdownDocument(String markdown, long version,
      @JsonInclude(JsonInclude.Include.NON_NULL) String routeArticleUrl,
      @JsonInclude(JsonInclude.Include.NON_NULL) String routeArticleLabel) {
    public MarkdownDocument(String markdown, long version) { this(markdown, version, null, null); }
  }
  public record MarkdownInput(@NotNull @Size(max=ArticleMarkdown.MAX_LENGTH) String markdown,
                              @NotNull @Min(0) Long version,
                              @Size(max=2048) String routeArticleUrl,
                              @Size(max=32) String routeArticleLabel) {
    public MarkdownInput(String markdown, Long version, String url) { this(markdown, version, url, null); }
    public MarkdownInput(String markdown, Long version) { this(markdown, version, null, null); }
  }
}
