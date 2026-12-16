FROM dock.mau.dev/mautrix/signal:v0.2611.0@sha256:5e6e8f4a9b840e71484e330538a73994a8b31bc11a10054ef662971019bc2d2f
COPY bridge/start.sh /start.sh
ENV NETWORK=signal
ENTRYPOINT ["/start.sh"]
CMD []
