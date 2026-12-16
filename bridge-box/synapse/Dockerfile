FROM matrixdotorg/synapse:v1.167.0@sha256:f71842bcef5d2b5e233944500f60ac1e11220425dccb125f8e1212ec25e3138a
COPY synapse/up_comms_box.py /opt/up-comms/up_comms_box.py
COPY synapse/start.py /opt/up-comms/start.py
ENV PYTHONPATH=/opt/up-comms
ENTRYPOINT ["python", "/opt/up-comms/start.py"]
