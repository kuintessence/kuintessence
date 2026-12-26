FROM scheduler-runtime

# Keep the preview agent and its ordinary jobs outside the privileged service accounts.
RUN useradd --create-home --user-group --shell /bin/bash kq-preview
ENV KQ_PREVIEW_SLURM=1 \
    BUN_INSTALL_CACHE_DIR=/home/kq-preview/.bun/install/cache

COPY --from=preview-workspace /workspace /workspace
# Recipes and source materials must be imported through the platform.
RUN printf 'repos:: {}\n' > /opt/spack/etc/spack/repos.yaml
ENV GIT_CONFIG_GLOBAL=/dev/null \
    GIT_CONFIG_NOSYSTEM=1
WORKDIR /workspace
