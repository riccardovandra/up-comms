FROM postgres:18.6-alpine@sha256:9ba53c7d41ea093baf5c1ba635ba5434c4f979880527d49bb7d9237d3193085b
COPY postgres/databases.sh /docker-entrypoint-initdb.d/10-databases.sh
# Synapse needs the C locale. One small instance for four small databases.
ENV POSTGRES_INITDB_ARGS="--encoding=UTF8 --locale=C"
COPY postgres/start.sh /usr/local/bin/start.sh
ENTRYPOINT ["/usr/local/bin/start.sh"]
