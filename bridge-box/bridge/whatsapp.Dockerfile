FROM dock.mau.dev/mautrix/whatsapp:v0.2611.0@sha256:0f44d561ea591072182ea99bebd463fa8acd0af8400eb3f9c88a90a8cc569805
COPY bridge/start.sh /start.sh
ENV NETWORK=whatsapp
ENTRYPOINT ["/start.sh"]
CMD []
