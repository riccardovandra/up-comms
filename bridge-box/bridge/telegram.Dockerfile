FROM dock.mau.dev/mautrix/telegram:v0.2611.0@sha256:fe78dbce96dca82f077371f429776ab1fee3b65ddc83924a257279b142160945
COPY bridge/start.sh /start.sh
ENV NETWORK=telegram
ENTRYPOINT ["/start.sh"]
CMD []
