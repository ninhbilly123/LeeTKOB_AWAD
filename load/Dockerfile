# Standalone non-root PA#5 Criterion 4 load-test runner container (Task D5).
# Runs with zero volume mounts and network-only access:
#   docker build -t leetkob-load:pa5 load
#   docker run --rm -e BASE_URL=... -e TA_USERNAME=... -e TA_PASSWORD=... \
#     -e CLASS_ID=... -e INVITE_CODE=... \
#     -e OBSERVER_USERNAME=... -e OBSERVER_PASSWORD=... leetkob-load:pa5

FROM node:22.14-alpine
WORKDIR /app

ENV NODE_ENV=production

COPY --chown=node:node solutions.mjs load-test.mjs ./

USER node

ENTRYPOINT ["node", "/app/load-test.mjs"]
