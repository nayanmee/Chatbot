FROM python:3.13-slim AS mcp
WORKDIR /app
COPY mcp_server/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && \
    mkdir -p /data/datasets /run/fieldnote && chown 10001:10001 /data/datasets /run/fieldnote
COPY mcp_server/*.py mcp_server/
COPY docker/serve_tools.py .
USER 10001:10001
CMD ["python3", "-B", "serve_tools.py"]

FROM node:24-bookworm-slim AS ui
WORKDIR /ui
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /app
COPY pom.xml .
RUN mvn -B -ntp -q dependency:copy-dependencies -DincludeScope=runtime -DoutputDirectory=target/lib
COPY src/main/ src/main/
COPY --from=ui /ui/dist/ frontend/dist/
RUN mvn -B -ntp -q compile

FROM eclipse-temurin:21-jre-jammy AS jre
FROM python:3.13-slim AS backend
WORKDIR /app
COPY --from=jre /opt/java/openjdk /opt/java/openjdk
ENV PATH="/opt/java/openjdk/bin:${PATH}" CLASSPATH="/app/classes:/app/lib/*"
RUN java -version && mkdir -p /data/datasets /data/state && chown 10001:10001 /data/datasets /data/state
COPY --from=build /app/target/lib/ lib/
COPY --from=build /app/target/classes/ classes/
COPY demo/support.py demo/ecommerce.py demo/
RUN python3 demo/ecommerce.py
COPY docker/backend.sh .
USER 10001:10001
CMD ["sh", "backend.sh"]
