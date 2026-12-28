# frozen_string_literal: true

# Fail a local `jekyll build` or `jekyll serve` when any file under reviews/
# is ignored by Git or not tracked.
#
# A review only reaches the live site if Git tracks it. One review went missing
# because a .gitignore rule matched it, so it was never committed and the build
# silently left it out. GitHub Pages ignores custom plugins, so that side is
# covered by .github/workflows/check_review_tracking.yml instead.

require "open3"

Jekyll::Hooks.register :site, :after_init do |site|
  root = site.source
  reviews = File.join(root, "reviews")
  next unless File.directory?(reviews)

  def review_tracking_git(root, *args)
    stdout, stderr, status = Open3.capture3("git", "ls-files", *args, "--", "reviews", chdir: root)
    unless status.success?
      raise Jekyll::Errors::FatalException, "git ls-files failed: #{stderr.strip}"
    end
    stdout.lines.map(&:strip).reject(&:empty?)
  end

  ignored = review_tracking_git(root, "--others", "--ignored", "--exclude-standard")
  untracked = review_tracking_git(root, "--others", "--exclude-standard")

  next if ignored.empty? && untracked.empty?

  lines = []
  ignored.each { |path| lines << "  ignored by Git:  #{path}" }
  untracked.each { |path| lines << "  not tracked:     #{path}" }
  raise Jekyll::Errors::FatalException,
        "A file under reviews/ is ignored or not tracked by Git, so the build " \
        "would leave it out:\n#{lines.join("\n")}\n" \
        "Fix .gitignore, or run `git add` on these files, then build again."
end
